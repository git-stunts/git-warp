import { describe, expect, it } from 'vitest';
import { listedWriter, NEWCOMER, ownNode, presenceSeed, presenceWrites, type PresenceFoldWrites, type PresenceSeed } from '../../../../helpers/presenceHub.ts';
import { chunkOf, referenceDirectoryWrites } from '../../../../helpers/selectionDirectoryFixtures.ts';

/*
 * The property-key bound of S3 (#1281 C3c, #1293): the presence directory
 * writes of one patch do not grow with the number of its property keys.
 * `test/performance/presence-write-bound.ts` measures the same fold at the
 * local writer limit of 4,095 listed writers and one newcomer.
 */

/** Enough listed writers to split the root bucket (32 entries) into branches on both views. */
const LISTED = 512;
const KEYS = [0, 1, 8, 64];
const CHUNK = 65_536;

let seed: Promise<PresenceSeed> | null = null;
/** The listed writers each filled all 64 keys on their own nodes. Each test writes to its own fork. */
async function hub(): Promise<PresenceSeed> {
  seed ??= presenceSeed(LISTED, 64);
  const { store, root } = await seed;
  return { store: store.fork(), root };
}

const listedChunks = Array.from({ length: LISTED }, (_unused, position) => chunkOf(listedWriter(position)));
const JOIN = referenceDirectoryWrites(listedChunks, [...listedChunks, chunkOf(NEWCOMER)]);

describe('the shared presence directory bound (#816 S3, #1293)', () => {
  it('a newcomer with K keys writes D directory records, the same for every K, and K blocks', async () => {
    expect(JOIN).toBeGreaterThan(2);
    const rows: PresenceFoldWrites[] = [];
    for (const keys of KEYS) {
      const writes = await presenceWrites(await hub(), ownNode(NEWCOMER, keys));
      expect(writes.presenceBlocks, `${String(keys)} keys`).toBe(keys);
      expect(writes.presenceDirectory, `${String(keys)} keys`).toHaveLength(keys === 0 ? 0 : JOIN);
      rows.push(writes);
    }
    const [none, one, ...more] = rows;
    // K = 0 is the unchanged S2 work; every other K adds only presence records to it.
    expect(rows.every((row) => row.otherSelection.join() === none?.otherSelection.join())).toBe(true);
    expect(more.map((row) => [row.presenceDirectory, row.presenceDirectoryBytes])).toEqual(more.map(() => [one?.presenceDirectory, one?.presenceDirectoryBytes]));
    // One block is one 128-byte bitset and its address; a small constant bounds each.
    expect(rows.every((row) => row.presenceBlockBytes <= 512 * row.presenceBlocks)).toBe(true);
  });

  it('later touches in the same block write no directory record; a new block changes one mask and a new chunk joins once', async () => {
    const { store, root } = await hub();
    const joined = await presenceWrites({ store, root }, ownNode(NEWCOMER, 8));
    const again = await presenceWrites({ store, root: joined.root }, ownNode(NEWCOMER, 64, 2));
    expect([again.presenceDirectory.length, again.presenceBlocks]).toEqual([0, 64]);
    const block = await presenceWrites({ store, root: again.root }, ownNode(NEWCOMER, 64, 1_025));
    expect([block.presenceDirectory.length, block.presenceBlocks]).toEqual([1, 64]);
    const chunk = await presenceWrites({ store, root: block.root }, ownNode(NEWCOMER, 64, CHUNK + 1));
    const before = [...listedChunks, chunkOf(NEWCOMER)];
    expect([chunk.presenceDirectory.length, chunk.presenceBlocks])
      .toEqual([referenceDirectoryWrites(before, [...before, chunkOf(NEWCOMER, CHUNK + 1)]), 64]);
  });

  it('splits a full bucket once for all the keys of the patch', async () => {
    const full = Array.from({ length: 32 }, (_unused, position) => chunkOf(listedWriter(position)));
    const split = referenceDirectoryWrites(full, [...full, chunkOf(NEWCOMER)]);
    for (const keys of [1, 64]) {
      const { store, root } = await presenceSeed(32, 1);
      const writes = await presenceWrites({ store, root }, ownNode(NEWCOMER, keys));
      expect([writes.presenceDirectory.length, writes.presenceBlocks]).toEqual([split, keys]);
    }
  });
});
