import { describe, expect, it } from 'vitest';
import OperationAbortedError from '../../../../src/domain/errors/OperationAbortedError.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';

/** Counts from 1 to a limit, and records its pulls and its cleanup. */
class CountingSource implements AsyncIterable<number> {
  pulled = 0;
  closed = 0;
  private readonly _limit: number;

  constructor(limit: number) {
    this._limit = limit;
  }

  [Symbol.asyncIterator](): AsyncIterator<number> {
    return {
      next: async () => {
        if (this.pulled === this._limit) {
          return { value: undefined, done: true };
        }
        this.pulled++;
        return { value: this.pulled, done: false };
      },
      return: async () => {
        this.closed++;
        return { value: undefined, done: true };
      },
    };
  }
}

async function take(stream: WarpStream<number>, count: number): Promise<number[]> {
  const items: number[] = [];
  for await (const item of stream) {
    items.push(item);
    if (items.length === count) {
      break;
    }
  }
  return items;
}

describe('WarpStream.tee() branch retirement', () => {
  it('ends a branch and drops its backlog when its consumer stops', async () => {
    const [stopped, active] = WarpStream.of(1, 2, 3).tee();

    expect(await take(stopped, 1)).toEqual([1]);
    expect(await active.collect()).toEqual([1, 2, 3]);

    expect(await stopped.collect()).toEqual([]);
  });

  it('keeps the source open for the branch that is still active', async () => {
    const source = new CountingSource(4);
    const [stopped, active] = new WarpStream(source).tee();

    await take(stopped, 2);

    expect(source.closed).toBe(0);
    expect(await active.collect()).toEqual([1, 2, 3, 4]);
    expect(source.closed).toBe(0);
  });

  it('delivers the backlog of the slower branch after the faster branch stops', async () => {
    const source = new CountingSource(5);
    const [fast, slow] = new WarpStream(source).tee();

    expect(await take(fast, 3)).toEqual([1, 2, 3]);

    expect(await slow.collect()).toEqual([1, 2, 3, 4, 5]);
  });

  it('closes the source once, when the last branch stops', async () => {
    const source = new CountingSource(5);
    const [left, right] = new WarpStream(source).tee();

    await take(left, 1);
    await take(right, 2);
    await take(right, 1);

    expect([source.pulled, source.closed]).toEqual([2, 1]);
  });

  it('counts a branch that is returned twice as one retirement', async () => {
    const source = new CountingSource(3);
    const [left, right] = new WarpStream(source).tee();
    const stopped = left[Symbol.asyncIterator]();

    await stopped.return?.();
    await stopped.return?.();
    expect(source.closed).toBe(0);
    expect(await take(right, 1)).toEqual([1]);
    await stopped.return?.();

    expect(source.closed).toBe(1);
  });

  it('does not pull the source for a branch that has retired', async () => {
    const source = new CountingSource(3);
    const [left, right] = new WarpStream(source).tee();
    const stopped = left[Symbol.asyncIterator]();

    await stopped.return?.();

    expect(await stopped.next()).toEqual({ value: undefined, done: true });
    expect(source.pulled).toBe(0);
    expect(await right.collect()).toEqual([1, 2, 3]);
  });

  it('does not close a source that completed by itself', async () => {
    const source = new CountingSource(2);
    const [left, right] = new WarpStream(source).tee();

    await left.collect();
    await take(right, 1);

    expect(source.closed).toBe(0);
  });

  it('ends a pull that is in flight when every branch retires', async () => {
    let settlePull: (result: IteratorResult<number>) => void = () => undefined;
    let closed = 0;
    const source: AsyncIterable<number> = {
      [Symbol.asyncIterator]: () => ({
        next: () => new Promise((resolve) => { settlePull = resolve; }),
        return: async () => {
          closed++;
          return { value: undefined, done: true };
        },
      }),
    };
    const [left, right] = new WarpStream(source).tee();
    const leftIterator = left[Symbol.asyncIterator]();
    const pending = leftIterator.next();

    await leftIterator.return?.();
    await right[Symbol.asyncIterator]().return?.();
    settlePull({ value: 1, done: false });

    expect(closed).toBe(1);
    expect(await pending).toEqual({ value: undefined, done: true });
  });

  it('closes the source when a shared signal stops a branch before its first pull', async () => {
    const controller = new AbortController();
    const source = new CountingSource(5);
    const [left, right] = new WarpStream(source, { signal: controller.signal }).tee();

    await take(left, 1);
    controller.abort();

    await expect(right.collect()).rejects.toBeInstanceOf(OperationAbortedError);
    expect(source.closed).toBe(1);
  });

  it('keeps the abort as the failure when closing the source also fails', async () => {
    const controller = new AbortController();
    let closed = 0;
    const source: AsyncIterable<number> = {
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ value: 1, done: false }),
        return: async () => {
          closed++;
          throw new Error('close failed');
        },
      }),
    };
    const [left, right] = new WarpStream(source, { signal: controller.signal }).tee();

    await take(left, 1);
    controller.abort();

    await expect(right.collect()).rejects.toBeInstanceOf(OperationAbortedError);
    expect(closed).toBe(1);
  });

  it('accepts a source whose iterator has no return method', async () => {
    const source: AsyncIterable<number> = {
      [Symbol.asyncIterator]: () => ({ next: async () => ({ value: 7, done: false }) }),
    };
    const [left, right] = new WarpStream(source).tee();

    expect(await take(left, 2)).toEqual([7, 7]);
    expect(await take(right, 1)).toEqual([7]);
  });

  it('gives both active branches every item in source order at different speeds', async () => {
    const [left, right] = new WarpStream(new CountingSource(4)).tee();
    const slow = left[Symbol.asyncIterator]();
    const fast = right[Symbol.asyncIterator]();
    const slowItems: number[] = [];
    const fastItems: number[] = [];

    fastItems.push((await fast.next()).value, (await fast.next()).value);
    slowItems.push((await slow.next()).value);
    fastItems.push((await fast.next()).value, (await fast.next()).value);
    slowItems.push((await slow.next()).value, (await slow.next()).value, (await slow.next()).value);

    expect(fastItems).toEqual([1, 2, 3, 4]);
    expect(slowItems).toEqual([1, 2, 3, 4]);
    expect([(await slow.next()).done, (await fast.next()).done]).toEqual([true, true]);
  });

  it('gives both active branches the source failure', async () => {
    const failure = new Error('source failed');
    async function* failing(): AsyncGenerator<number> {
      yield 1;
      throw failure;
    }
    const [left, right] = new WarpStream(failing()).tee();

    const outcomes = await Promise.allSettled([left.collect(), right.collect()]);

    expect(outcomes).toEqual([
      { status: 'rejected', reason: failure },
      { status: 'rejected', reason: failure },
    ]);
  });

  it('gives a slower branch every item of a synchronous generator before its failure', async () => {
    const failure = new Error('source failed');
    function* failing(): Generator<number> {
      yield 1;
      yield 2;
      throw failure;
    }
    const branches = WarpStream.from(failing()).tee();
    const received: number[][] = [[], []];

    for (const [index, branch] of branches.entries()) {
      const reading = branch.forEach((item) => { received[index]?.push(item); });
      await expect(reading).rejects.toBe(failure);
    }

    expect(received).toEqual([[1, 2], [1, 2]]);
  });
});
