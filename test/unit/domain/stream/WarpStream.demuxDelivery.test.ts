import { describe, expect, it } from 'vitest';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';

const FAILURE = new Error('source failed');

/** Yields the items, then fails. */
async function* failAfter(...items: string[]): AsyncGenerator<string> {
  yield* items;
  throw FAILURE;
}

/** Routes items by their first letter. */
function demuxByLetter(stream: WarpStream<string>): { a: AsyncIterator<string>; b: AsyncIterator<string> } {
  const branches = stream.demux((item) => item.charAt(0), ['a', 'b']);
  return { a: iteratorOf(branches, 'a'), b: iteratorOf(branches, 'b') };
}

function iteratorOf(branches: Map<string, WarpStream<string>>, key: string): AsyncIterator<string> {
  const branch = branches.get(key);
  if (branch === undefined) {
    throw new Error(`missing branch ${key}`);
  }
  return branch[Symbol.asyncIterator]();
}

describe('WarpStream.demux() delivery before a source failure', () => {
  it('delivers a value buffered for a branch that had not pulled yet', async () => {
    const { a, b } = demuxByLetter(new WarpStream(failAfter('a1', 'b1')));

    expect(await a.next()).toEqual({ value: 'a1', done: false });
    await expect(a.next()).rejects.toBe(FAILURE);

    expect(await b.next()).toEqual({ value: 'b1', done: false });
    await expect(b.next()).rejects.toBe(FAILURE);
  });

  it('drains the whole backlog in order, then repeats the original failure', async () => {
    const { a, b } = demuxByLetter(new WarpStream(failAfter('b1', 'b2', 'a1', 'b3')));

    expect(await a.next()).toEqual({ value: 'a1', done: false });
    await expect(a.next()).rejects.toBe(FAILURE);

    expect([await b.next(), await b.next(), await b.next()]).toEqual([
      { value: 'b1', done: false },
      { value: 'b2', done: false },
      { value: 'b3', done: false },
    ]);
    await expect(b.next()).rejects.toBe(FAILURE);
    await expect(b.next()).rejects.toBe(FAILURE);
  });

  it('gives the failure to every pull that already waits', async () => {
    const { a, b } = demuxByLetter(new WarpStream(failAfter('a1')));

    const outcomes = await Promise.allSettled([a.next(), a.next(), b.next()]);

    expect(outcomes).toEqual([
      { status: 'fulfilled', value: { value: 'a1', done: false } },
      { status: 'rejected', reason: FAILURE },
      { status: 'rejected', reason: FAILURE },
    ]);
    await expect(b.next()).rejects.toBe(FAILURE);
  });

  it('delivers the backlog before a classifier failure', async () => {
    const failure = new Error('classifier failed');
    const branches = WarpStream.of('b1', 'poison').demux((item) => {
      if (item === 'poison') {
        throw failure;
      }
      return item.charAt(0);
    }, ['a', 'b']);
    const a = iteratorOf(branches, 'a');
    const b = iteratorOf(branches, 'b');

    await expect(a.next()).rejects.toBe(failure);

    expect(await b.next()).toEqual({ value: 'b1', done: false });
    await expect(b.next()).rejects.toBe(failure);
  });

  it('keeps answering done after a source that ended without a failure', async () => {
    const { a, b } = demuxByLetter(WarpStream.of('b1', 'a1'));

    expect(await a.next()).toEqual({ value: 'a1', done: false });
    expect((await a.next()).done).toBe(true);

    expect(await b.next()).toEqual({ value: 'b1', done: false });
    expect((await b.next()).done).toBe(true);
    expect((await b.next()).done).toBe(true);
  });
});
