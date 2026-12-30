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
    source.pulls[0]?.resolve({ value: 'late', done: false });

    expect(await pending).toEqual({ value: undefined, done: true });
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
