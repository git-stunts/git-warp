import { describe, expect, it } from 'vitest';
import ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeRoot from '../../../src/domain/services/cone/ConeRoot.ts';
import InMemoryConeRecordStore from '../../helpers/InMemoryConeRecordStore.ts';

/*
 * fork() gives a test an isolated copy of a seed store (#1341, #1349).
 * Oracle: a fork reads every root and head of its seed, and its own writes,
 * publications, retains, drops and counters reach neither the seed nor
 * another fork. Each assertion fails when fork() returns `this`.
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
});
