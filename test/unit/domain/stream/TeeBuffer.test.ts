import { describe, expect, it } from 'vitest';
import TeeBranch from '../../../../src/domain/stream/TeeBranch.ts';
import TeeBuffer from '../../../../src/domain/stream/TeeBuffer.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';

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
