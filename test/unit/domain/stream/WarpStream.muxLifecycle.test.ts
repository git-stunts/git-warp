import { describe, expect, it, vi } from 'vitest';
import OperationAbortedError from '../../../../src/domain/errors/OperationAbortedError.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';

/** An async source that records how its iterator is used and closed. */
class RecordedSource implements AsyncIterable<string> {
  opened = 0;
  closed = 0;
  private readonly _items: readonly string[];
  private readonly _failure: Error | undefined;
  private readonly _closeFailure: Error | undefined;

  constructor(
    items: readonly string[],
    options: { readonly failure?: Error; readonly closeFailure?: Error } = {},
  ) {
    this._items = items;
    this._failure = options.failure;
    this._closeFailure = options.closeFailure;
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    this.opened++;
    let index = 0;
    return {
      next: async () => {
        const value = this._items[index++];
        if (value !== undefined) {
          return { value, done: false };
        }
        if (this._failure !== undefined) {
          throw this._failure;
        }
        return { value: undefined, done: true };
      },
      return: async () => {
        this.closed++;
        if (this._closeFailure !== undefined) {
          throw this._closeFailure;
        }
        return { value: undefined, done: true };
      },
    };
  }
}

async function takeFirst(stream: WarpStream<string>): Promise<string | undefined> {
  let first: string | undefined;
  for await (const item of stream) {
    first = item;
    break;
  }
  return first;
}

describe('WarpStream.mux() input lifecycle', () => {
  it('runs the cleanup of every input when the consumer breaks', async () => {
    const cleaned: string[] = [];
    async function* input(name: string): AsyncGenerator<string> {
      try {
        yield `${name}1`; // The consumer stops while both inputs are suspended here.
      } finally {
        cleaned.push(name);
      }
    }

    const first = await takeFirst(WarpStream.mux(new WarpStream(input('a')), new WarpStream(input('b'))));

    expect(first).toBe('a1');
    expect(cleaned.sort()).toEqual(['a', 'b']);
  });

  it('closes synchronous generators adapted by from()', async () => {
    const cleaned: string[] = [];
    function* input(name: string): Generator<string> {
      try {
        yield `${name}1`; // The consumer stops while both inputs are suspended here.
      } finally {
        cleaned.push(name);
      }
    }

    await takeFirst(WarpStream.mux(WarpStream.from(input('a')), WarpStream.from(input('b'))));

    expect(cleaned.sort()).toEqual(['a', 'b']);
  });

  it('does not close inputs that completed by themselves', async () => {
    const left = new RecordedSource(['a1', 'a2']);
    const right = new RecordedSource(['b1']);

    const items = await WarpStream.mux(new WarpStream(left), new WarpStream(right)).collect();

    expect(items.sort()).toEqual(['a1', 'a2', 'b1']);
    expect([left.closed, right.closed]).toEqual([0, 0]);
  });

  it('closes only the unfinished inputs when one completed before the break', async () => {
    const completed = new RecordedSource([]);
    const unfinished = new RecordedSource(['b1', 'b2']);

    await takeFirst(WarpStream.mux(new WarpStream(completed), new WarpStream(unfinished)));

    expect([completed.closed, unfinished.closed]).toEqual([0, 1]);
  });

  it('closes the other inputs and keeps the input failure as the primary failure', async () => {
    const failure = new Error('input failed');
    const failing = new RecordedSource([], { failure });
    const sibling = new RecordedSource(['b1', 'b2'], { closeFailure: new Error('close failed') });

    const collected = WarpStream.mux(new WarpStream(failing), new WarpStream(sibling)).collect();

    await expect(collected).rejects.toBe(failure);
    expect([failing.closed, sibling.closed]).toEqual([0, 1]);
  });

  it('observes the pull that a sibling still has in flight when an input fails', async () => {
    const failure = new Error('first failure');
    const cleaned: string[] = [];
    let rejectPull: (reason: Error) => void = () => undefined;
    const pull = new Promise<string>((_resolve, reject) => { rejectPull = reject; });
    async function* late(): AsyncGenerator<string> {
      try {
        yield await pull;
      } finally {
        cleaned.push('late');
      }
    }
    const failing = new RecordedSource([], { failure });

    const collected = WarpStream.mux(new WarpStream(failing), new WarpStream(late())).collect();
    rejectPull(new Error('second failure'));

    await expect(collected).rejects.toBe(failure);
    // Vitest also fails this file if the second rejection is left unhandled.
    expect(cleaned).toEqual(['late']);
  });

  it('waits for the cleanup of a sibling with a pull in flight before it reports the failure', async () => {
    vi.useFakeTimers();
    try {
      const failure = new Error('input failed');
      const events: string[] = [];
      let settlePull: (value: string) => void = () => undefined;
      const pull = new Promise<string>((resolve) => { settlePull = resolve; });
      async function* pending(): AsyncGenerator<string> {
        events.push('pulled');
        try {
          yield await pull;
        } finally {
          events.push('cleaned');
        }
      }
      const failing = new RecordedSource([], { failure });

      const outcome = WarpStream.mux(new WarpStream(failing), new WarpStream(pending())).collect()
        .catch((error: Error) => { events.push('rejected'); return error; });
      // Drains the microtasks: a merge that does not wait has rejected by now.
      await vi.advanceTimersByTimeAsync(0);
      expect(events).toEqual(['pulled']);

      settlePull('late');

      await expect(outcome).resolves.toBe(failure);
      expect(events).toEqual(['pulled', 'cleaned', 'rejected']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes the inputs when a downstream signal cancels the stream', async () => {
    const controller = new AbortController();
    const left = new RecordedSource(['a1', 'a2']);
    const right = new RecordedSource(['b1', 'b2']);
    const muxed = WarpStream.mux(new WarpStream(left), new WarpStream(right));

    const consumed = new WarpStream(muxed, { signal: controller.signal })
      .forEach(() => { controller.abort(); });

    await expect(consumed).rejects.toBeInstanceOf(OperationAbortedError);
    expect([left.closed, right.closed]).toEqual([1, 1]);
  });

  it('reports a cleanup failure when the consumer breaks without a failure of its own', async () => {
    const closeFailure = new Error('close failed');
    const left = new RecordedSource(['a1', 'a2'], { closeFailure });
    const right = new RecordedSource(['b1', 'b2']);

    await expect(takeFirst(WarpStream.mux(new WarpStream(left), new WarpStream(right))))
      .rejects.toBe(closeFailure);
    expect([left.closed, right.closed]).toEqual([1, 1]);
  });

  it('closes the inputs already opened when a later input fails to open', async () => {
    const failure = new Error('open failed');
    const opened = new RecordedSource(['a1']);
    const unopenable: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => { throw failure; },
    };

    await expect(WarpStream.mux(new WarpStream(opened), new WarpStream(unopenable)).collect())
      .rejects.toBe(failure);
    expect([opened.opened, opened.closed]).toEqual([1, 1]);
  });

  it('accepts inputs whose iterators have no return method', async () => {
    const endless: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({ next: async () => ({ value: 'x', done: false }) }),
    };

    expect(await takeFirst(WarpStream.mux(new WarpStream(endless), WarpStream.from(['y', 'z'])))).toBe('x');
  });
});
