import { describe, expect, it } from 'vitest';
import ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeRoot from '../../../src/domain/services/cone/ConeRoot.ts';
import InMemoryConeRecordStore from '../../helpers/InMemoryConeRecordStore.ts';

/*
 * fork() gives a test an isolated copy of a seed store (#1341, #1349).
 * Oracle: a fork reads every root and head of its seed, and its own writes,
 * publications, retains, drops and counters reach neither the seed nor
 * another fork, and the seed's later changes do not reach a fork. The first
 * test checks only what a fork reads, so it passes when fork() returns
 * `this`; every later test fails then. The retained-lane test also fails when
 * a fork shares the seed's retained arrays.
 */
describe('InMemoryConeRecordStore.fork', () => {
  const lane = ConeBasisHead.forLane('events');
  const other = ConeBasisHead.forLane('other');

  async function seeded(): Promise<{ seed: InMemoryConeRecordStore; seedRoot: ConeRoot }> {
    const seed = new InMemoryConeRecordStore();
    const seedRoot = await seed.writeRecords(ConeRoot.empty(), []);
    seed.forceHead(lane);
    return { seed, seedRoot };
  }

  it('reads the roots and heads of its seed', async () => {
    const { seed, seedRoot } = await seeded();
    const fork = seed.fork();
    expect(fork.allRecords(seedRoot)).toEqual([]);
    expect(await fork.readBasis(lane)).toBe(await seed.readBasis(lane));
  });

  it('keeps its writes, publications, retains, drops and counters out of the seed and other forks', async () => {
    const { seed, seedRoot } = await seeded();
    const first = seed.fork();
    const second = seed.fork();
    const seedHead = await seed.readBasis(lane);

    const written = await first.writeRecords(seedRoot, []);
    const published = first.forceHead(other);
    await first.retainBasis('events', published);
    await first.dropBasis(lane);
    first.recordReads = 7;
    first.recordWrites = 9;

    expect(() => seed.allRecords(written)).toThrow('Unknown cone root');
    expect(() => second.allRecords(written)).toThrow('Unknown cone root');
    for (const store of [seed, second]) {
      expect(await store.readBasis(other)).toBeNull();
      expect(store.retained('events')).toEqual([]);
      expect(await store.readBasis(lane)).toBe(seedHead);
      expect({ reads: store.recordReads, writes: store.recordWrites }).toEqual({ reads: 0, writes: 0 });
    }
  });

  it('keeps a retain on a lane that the seed already retains out of the seed and other forks', async () => {
    const { seed } = await seeded();
    const seedRetained = seed.forceHead(other);
    await seed.retainBasis('events', seedRetained);
    const first = seed.fork();
    const second = seed.fork();

    expect(first.retained('events')).toEqual([seedRetained]);
    await first.retainBasis('events', first.forceHead(other));

    expect(first.retained('events')).toHaveLength(2);
    for (const store of [seed, second]) {
      expect(store.retained('events')).toEqual([seedRetained]);
    }
  });

  it('keeps the seed\'s writes, publications and retains after the fork out of the fork', async () => {
    const { seed, seedRoot } = await seeded();
    const fork = seed.fork();

    const written = await seed.writeRecords(seedRoot, []);
    const published = seed.forceHead(other);
    await seed.retainBasis('events', published);

    expect(() => fork.allRecords(written)).toThrow('Unknown cone root');
    expect(await fork.readBasis(other)).toBeNull();
    expect(fork.retained('events')).toEqual([]);
  });
});
