import { setImmediate as nextTurn } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import TeeBranch from '../../../../src/domain/stream/TeeBranch.ts';
import TeeBuffer from '../../../../src/domain/stream/TeeBuffer.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';

/** A source whose pulls stay open until the test settles them. */
class ManualSource implements AsyncIterable<string> {
  readonly pulls: PromiseWithResolvers<IteratorResult<string>>[] = [];

  [Symbol.asyncIterator](): AsyncIterator<string> {
    return {
      next: () => {
        const pull = Promise.withResolvers<IteratorResult<string>>();
        this.pulls.push(pull);
        return pull.promise;
      },
    };
  }
}

describe('TeeBuffer source pulls', () => {
  it('shares one pull between branches that wait together', async () => {
    const source = new ManualSource();
    const buffer = new TeeBuffer(source);
    const left = new TeeBranch(buffer);
    const right = new TeeBranch(buffer);

    const both = Promise.all([left.next(), right.next()]);
    expect(source.pulls).toHaveLength(1);
    source.pulls[0]?.resolve({ value: 'a', done: false });

    expect(await both).toEqual([{ value: 'a', done: false }, { value: 'a', done: false }]);
    expect(source.pulls).toHaveLength(1);
  });

  it('does not pull a failed source again', async () => {
    const failure = new Error('source failed');
    const source = new ManualSource();
    const branch = new TeeBranch(new TeeBuffer(source));

    const first = branch.next();
    source.pulls[0]?.reject(failure);
    await expect(first).rejects.toBe(failure);
    const second = branch.next();

    expect(source.pulls).toHaveLength(1);
    await expect(second).rejects.toBe(failure);
  });

  it('drops an item that arrives after the last branch retired', async () => {
    const source = new ManualSource();
    const buffer = new TeeBuffer(source);
    const branch = new TeeBranch(buffer);

    const pending = branch.next();
    await branch.return();
    expect(await pending).toEqual({ value: undefined, done: true });

    source.pulls[0]?.resolve({ value: 'late', done: false });
    // The read has ended already, so let the buffer receive the late item.
    await nextTurn();
    expect(buffer.size).toBe(0);
  });

  it('ends a retired branch, not fails it, after the source failed', async () => {
    const failure = new Error('source failed');
    const source = new ManualSource();
    const buffer = new TeeBuffer(source);
    const retired = new TeeBranch(buffer);
    const active = new TeeBranch(buffer);

    await retired.return();
    const failing = active.next();
    source.pulls[0]?.reject(failure);
    await expect(failing).rejects.toBe(failure);

    expect(await retired.next()).toEqual({ value: undefined, done: true });
  });

  it.each([null, undefined])('raises the source failure %s at each read of both branches', async (reason) => {
    const source = new ManualSource();
    const buffer = new TeeBuffer(source);
    const left = new TeeBranch(buffer);
    const right = new TeeBranch(buffer);

    const waiting = [left.next(), right.next()];
    source.pulls[0]?.reject(reason);

    const rejected = { status: 'rejected', reason };
    expect(await Promise.allSettled(waiting)).toEqual([rejected, rejected]);
    expect(await Promise.allSettled([left.next(), right.next()])).toEqual([rejected, rejected]);
    expect(source.pulls).toHaveLength(1);
  });

  it('raises the failure of a source that throws from next()', async () => {
    const failure = new Error('next() threw');
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({ next: () => { throw failure; } }),
    };

    await expect(new TeeBranch(new TeeBuffer(source)).next()).rejects.toBe(failure);
  });

  it('does not close a source that failed', async () => {
    let closed = 0;
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(new Error('source failed')),
        return: async () => {
          closed++;
          return { value: undefined, done: true };
        },
      }),
    };
    const failed = new TeeBranch(new TeeBuffer(source));
    const unread = new TeeBranch(new TeeBuffer(source));

    await expect(failed.next()).rejects.toThrow('source failed');
    await failed.return();
    expect(closed).toBe(0);

    await unread.return();
    expect(closed).toBe(1);
  });

  it('delivers an undefined item to both branches', async () => {
    const buffer = new TeeBuffer(WarpStream.of(undefined, 'b'));
    const left = new TeeBranch(buffer);
    const right = new TeeBranch(buffer);

    const expected = [{ value: undefined, done: false }, { value: 'b', done: false }, { value: undefined, done: true }];
    expect([await left.next(), await left.next(), await left.next()]).toEqual(expected);
    expect([await right.next(), await right.next(), await right.next()]).toEqual(expected);
  });
});

/** An iterator that writes each number from 1 to 3 into one result object. */
class ReusingIterator {
  private readonly _result = { value: 0, done: false };

  next(): IteratorResult<number> {
    this._result.value++;
    this._result.done = this._result.value > 3;
    return this._result;
  }
}

/** A source that answers every pull with the given result. */
function answering(result: IteratorResult<number>): AsyncIterable<number> {
  return { [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve(result) }) };
}

describe('TeeBuffer source results', () => {
  const synchronous: Iterable<number> = { [Symbol.iterator]: () => new ReusingIterator() };
  const asynchronous: AsyncIterable<number> = {
    [Symbol.asyncIterator]: () => {
      const iterator = new ReusingIterator();
      return { next: async () => iterator.next() };
    },
  };

  it.each([
    ['an async source', new WarpStream(asynchronous)],
    ['WarpStream.from() on a synchronous source', WarpStream.from(synchronous)],
  ])('gives a slower branch each item of %s that reuses one result object', async (_label, stream) => {
    const [fast, slow] = stream.tee();

    expect(await fast.collect()).toEqual([1, 2, 3]);
    expect(await slow.collect()).toEqual([1, 2, 3]);
  });

  const failure = new Error('getter threw');
  it.each([
    ['value', { done: false as const, get value(): number { throw failure; } }],
    ['done', { value: 1, get done(): false { throw failure; } }],
  ])('raises the failure of a result whose %s getter throws, at each read of both branches', async (_label, result) => {
    const buffer = new TeeBuffer(answering(result));
    const left = new TeeBranch(buffer);
    const right = new TeeBranch(buffer);

    const rejected = { status: 'rejected', reason: failure };
    expect(await Promise.allSettled([left.next(), right.next(), left.next()])).toEqual([rejected, rejected, rejected]);
  });

  it.each([null, undefined])('raises a TypeError for the result %s, which is not an object', async (result) => {
    // @ts-expect-error A source that breaks the protocol must fail, not end or yield.
    const branch = new TeeBranch(new TeeBuffer(answering(result)));

    await expect(branch.next()).rejects.toThrow(TypeError);
    await expect(branch.next()).rejects.toThrow(TypeError);
  });
});

/** A source that gives the numbers from 1 to a limit and then fails in the given way. */
class FailingSource implements AsyncIterable<number> {
  pulled = 0;
  closed = 0;
  private readonly _limit: number;
  private readonly _fail: () => Promise<IteratorResult<number>>;

  constructor(limit: number, fail: () => Promise<IteratorResult<number>>) {
    this._limit = limit;
    this._fail = fail;
  }

  [Symbol.asyncIterator](): AsyncIterator<number> {
    return {
      next: () => {
        this.pulled++;
        return this.pulled > this._limit ? this._fail() : Promise.resolve({ value: this.pulled, done: false });
      },
      return: async () => {
        this.closed++;
        return { value: undefined, done: true };
      },
    };
  }
}

/** Reads one branch the given number of times, one read after the other. */
async function readTimes(branch: TeeBranch<number>, count: number): Promise<PromiseSettledResult<IteratorResult<number>>[]> {
  const outcomes: PromiseSettledResult<IteratorResult<number>>[] = [];
  for (let read = 0; read < count; read++) {
    outcomes.push(...await Promise.allSettled([branch.next()]));
  }
  return outcomes;
}

/** The outcomes of reads that get each item in the range. */
function delivered(first: number, last: number): PromiseSettledResult<IteratorResult<number>>[] {
  return Array.from({ length: last - first + 1 }, (_, index) => (
    { status: 'fulfilled', value: { value: first + index, done: false } }
  ));
}

describe('TeeBuffer source failure with items still to read', () => {
  const failure = new Error('source failed');
  const rejected = { status: 'rejected', reason: failure };
  const rejects = (): Promise<IteratorResult<number>> => Promise.reject(failure);
  const forms: [string, () => Promise<IteratorResult<number>>, unknown][] = [
    ['a rejection', rejects, failure],
    ['a rejection with null', () => Promise.reject(null), null],
    ['a rejection with undefined', () => Promise.reject(undefined), undefined],
    ['a synchronous throw of next()', () => { throw failure; }, failure],
    ['a throwing value getter', async () => ({ done: false, get value(): number { throw failure; } }), failure],
    ['a throwing done getter', async () => ({ value: 1, get done(): false { throw failure; } }), failure],
    // @ts-expect-error A result that is not an object breaks the protocol, and must fail.
    ['a result that is not an object', async () => null, expect.any(TypeError)],
  ];

  it.each(forms)('delivers 0, 1 or many items to the slower branch before %s', async (_label, fail, reason) => {
    for (const behind of [0, 1, 40]) {
      const source = new FailingSource(40, fail);
      const buffer = new TeeBuffer(source);
      const fast = new TeeBranch(buffer);
      const slow = new TeeBranch(buffer);
      const raised = [{ status: 'rejected', reason }, { status: 'rejected', reason }];

      expect(await readTimes(slow, 40 - behind)).toEqual(delivered(1, 40 - behind));
      expect(await readTimes(fast, 42)).toEqual([...delivered(1, 40), ...raised]);
      expect(buffer.size).toBe(behind);
      expect(await readTimes(slow, behind + 2)).toEqual([...delivered(41 - behind, 40), ...raised]);

      await Promise.all([fast.return(), slow.return()]);
      expect([buffer.size, source.pulled, source.closed]).toEqual([0, 41, 0]);
    }
  });

  it('raises the failure for each read that waits, and then delivers the backlog of the slower branch', async () => {
    const source = new ManualSource();
    const buffer = new TeeBuffer(source);
    const fast = new TeeBranch(buffer);
    const slow = new TeeBranch(buffer);

    const waiting = [fast.next(), fast.next(), fast.next()];
    source.pulls[0]?.resolve({ value: 'a', done: false });
    await waiting[0];
    await nextTurn();
    source.pulls[1]?.reject(failure);

    const item = { status: 'fulfilled', value: { value: 'a', done: false } };
    expect(await Promise.allSettled(waiting)).toEqual([item, rejected, rejected]);
    expect(await Promise.allSettled([slow.next(), slow.next(), slow.next()])).toEqual([item, rejected, rejected]);
    expect(source.pulls).toHaveLength(2);
  });

  it('delivers the backlogs of branches that are behind by different amounts', async () => {
    const source = new FailingSource(4, rejects);
    const buffer = new TeeBuffer(source);
    const [fast, near, far] = [new TeeBranch(buffer), new TeeBranch(buffer), new TeeBranch(buffer)];
    await readTimes(near, 3);
    await readTimes(far, 1);
    await readTimes(fast, 5);

    expect(await readTimes(far, 2)).toEqual(delivered(2, 3));
    expect(await readTimes(near, 2)).toEqual([...delivered(4, 4), rejected]);
    expect(await readTimes(far, 2)).toEqual([...delivered(4, 4), rejected]);
    expect([buffer.size, source.pulled]).toEqual([0, 5]);
  });

  it('releases the backlog of a branch that retires after the failure', async () => {
    const source = new FailingSource(4, rejects);
    const buffer = new TeeBuffer(source);
    const [fast, near, far] = [new TeeBranch(buffer), new TeeBranch(buffer), new TeeBranch(buffer)];
    await readTimes(near, 3);
    await readTimes(fast, 5);
    expect(buffer.size).toBe(4);

    await far.return();
    expect(buffer.size).toBe(1);
    expect(await far.next()).toEqual({ value: undefined, done: true });
    expect(await readTimes(near, 2)).toEqual([...delivered(4, 4), rejected]);

    await Promise.all([near.return(), fast.return()]);
    expect([buffer.size, source.pulled, source.closed]).toEqual([0, 5, 0]);
  });

  it('closes the source one time when every branch retires just before the failure', async () => {
    const source = new FailingSource(4, rejects);
    const buffer = new TeeBuffer(source);
    const [fast, slow] = [new TeeBranch(buffer), new TeeBranch(buffer)];
    await readTimes(fast, 4);

    await Promise.all([fast.return(), slow.return(), fast.return(), slow.return()]);
    expect([buffer.size, source.pulled, source.closed]).toEqual([0, 4, 1]);
    expect(await slow.next()).toEqual({ value: undefined, done: true });
    expect(source.pulled).toBe(4);
  });
});

/** Lets microtasks run. The await of the call itself is the first one. */
async function microtasks(count: number): Promise<void> {
  for (let turn = 1; turn < count; turn++) {
    await Promise.resolve();
  }
}

describe('TeeBuffer call order of staggered reads', () => {
  const GAPS = [1, 2, 3, 4, 5, 6, 7];

  it.each(GAPS)('gives the first item to the first of two reads of one branch, %i microtasks apart', async (gap) => {
    const branch = new TeeBranch(new TeeBuffer(WarpStream.of('a', 'b')));

    const first = branch.next();
    await microtasks(gap);
    const second = branch.next();

    expect(await Promise.all([first, second])).toEqual([{ value: 'a', done: false }, { value: 'b', done: false }]);
  });

  it.each(GAPS)('answers a chain of reads on both branches in call order, %i microtasks apart', async (gap) => {
    const buffer = new TeeBuffer(WarpStream.of(1, 2, 3, 4));
    const left = new TeeBranch(buffer);
    const right = new TeeBranch(buffer);
    const leftReads: Promise<IteratorResult<number>>[] = [];
    const rightReads: Promise<IteratorResult<number>>[] = [];

    for (let read = 0; read < 5; read++) {
      leftReads.push(left.next());
      await microtasks(gap);
      rightReads.push(right.next());
    }

    const expected = [...[1, 2, 3, 4].map((value) => ({ value, done: false })), { value: undefined, done: true }];
    expect(await Promise.all(leftReads)).toEqual(expected);
    expect(await Promise.all(rightReads)).toEqual(expected);
  });

  it('retires a branch at once while its reads wait, and answers the other branch', async () => {
    const source = new ManualSource();
    const buffer = new TeeBuffer(source);
    const stopped = new TeeBranch(buffer);
    const active = new TeeBranch(buffer);

    const abandoned = [stopped.next(), stopped.next()];
    const kept = active.next();
    const done = { value: undefined, done: true };

    expect(await stopped.return()).toEqual(done);
    expect(await Promise.all(abandoned)).toEqual([done, done]);
    source.pulls[0]?.resolve({ value: 'a', done: false });
    expect(await kept).toEqual({ value: 'a', done: false });
    expect([source.pulls.length, buffer.size]).toEqual([1, 0]);
  });

  it('ends a waiting read before the source has closed, and returns after it', async () => {
    const closing = Promise.withResolvers<IteratorResult<string>>();
    const buffer = new TeeBuffer<string>({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.withResolvers<IteratorResult<string>>().promise,
        return: () => closing.promise,
      }),
    });
    const waiting = new TeeBranch(buffer);
    const sibling = new TeeBranch(buffer);
    const events: string[] = [];

    const read = waiting.next().then((result) => { events.push(`read done: ${String(result.done)}`); });
    await sibling.return();
    const returned = waiting.return().then(() => { events.push('returned'); });
    await nextTurn();
    expect(events).toEqual(['read done: true']);

    closing.resolve({ value: undefined, done: true });
    await Promise.all([read, returned]);
    expect(events).toEqual(['read done: true', 'returned']);
  });
});

describe('TeeBuffer ownership', () => {
  it('holds an item only until every active branch has read it', async () => {
    const buffer = new TeeBuffer(WarpStream.of('a', 'b', 'c'));
    const fast = new TeeBranch(buffer);
    const slow = new TeeBranch(buffer);

    await fast.next();
    await fast.next();
    expect(buffer.size).toBe(2);

    await slow.next();
    expect(buffer.size).toBe(1);
  });

  it('releases the backlog of a branch when it retires, and holds none for it later', async () => {
    const buffer = new TeeBuffer(WarpStream.of('a', 'b', 'c'));
    const active = new TeeBranch(buffer);
    const retired = new TeeBranch(buffer);
    await active.next();
    await active.next();

    await retired.return();
    expect(buffer.size).toBe(0);

    expect(await active.next()).toEqual({ value: 'c', done: false });
    expect(buffer.size).toBe(0);
    expect(await retired.next()).toEqual({ value: undefined, done: true });
  });

  it('answers concurrent pulls of one branch in order', async () => {
    const branch = new TeeBranch(new TeeBuffer(WarpStream.of('a', 'b')));

    const results = await Promise.all([branch.next(), branch.next(), branch.next()]);

    expect(results).toEqual([
      { value: 'a', done: false },
      { value: 'b', done: false },
      { value: undefined, done: true },
    ]);
  });
});
