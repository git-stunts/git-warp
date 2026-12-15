import { afterEach, describe, expect, it, vi } from 'vitest';
import RetainedGraphError from '../../../src/domain/errors/RetainedGraphError.ts';
import { LIVENESS_INDEX } from '../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryBucket from '../../../src/domain/retained/SelectionDirectoryBucket.ts';
import { chunkOf, directoryRoots, entryOfChunk } from '../../helpers/selectionDirectoryFixtures.ts';
import ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeNodeRecord from '../../../src/domain/services/cone/ConeNodeRecord.ts';
import ConeRoot from '../../../src/domain/services/cone/ConeRoot.ts';
import ConeRecordCborCodec from '../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import InMemoryConeRecordStore from '../../helpers/InMemoryConeRecordStore.ts';

// The in-memory store applies the Git store's decode-bound check (#1292). It
// skips only records whose geometry the CBOR layout cannot encode; any other
// encoding failure is a test defect and must surface.

const [address] = directoryRoots({ index: LIVENESS_INDEX, set: 'node' });
const record = new SelectionDirectoryBucket(address, [entryOfChunk(chunkOf('writer'))]);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('InMemoryConeRecordStore.recordOverBound (#1292)', () => {
  it('finds a small record within the decode bound', () => {
    expect(new InMemoryConeRecordStore().recordOverBound(record)).toBeNull();
  });

  it('gives no bound for a record of a geometry that the CBOR layout cannot encode', () => {
    vi.spyOn(ConeRecordCborCodec.prototype, 'overBound').mockImplementation(() => {
      throw new RetainedGraphError('geometry 2', 'E_RETAINED_GEOMETRY_UNSUPPORTED');
    });
    expect(new InMemoryConeRecordStore().recordOverBound(record)).toBeNull();
  });

  it('rethrows another retained-graph refusal', () => {
    vi.spyOn(ConeRecordCborCodec.prototype, 'overBound').mockImplementation(() => {
      throw new RetainedGraphError('page invalid', 'E_RETAINED_PAGE_INVALID');
    });
    expect(() => new InMemoryConeRecordStore().recordOverBound(record)).toThrow(expect.objectContaining({ code: 'E_RETAINED_PAGE_INVALID' }));
  });

  it('rethrows an error that is not a retained-graph refusal', () => {
    vi.spyOn(ConeRecordCborCodec.prototype, 'overBound').mockImplementation(() => {
      throw new RangeError('codec defect');
    });
    expect(() => new InMemoryConeRecordStore().recordOverBound(record)).toThrow(RangeError);
  });
});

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

it('charges only matching records and stops before reading an unpaid node', async () => {
  const store = new InMemoryConeRecordStore();
  const first = ConeNodeRecord.empty('first');
  const second = ConeNodeRecord.empty('second');
  const root = await store.writeRecords(ConeRoot.empty(), [record, first, second]);
  const charge = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const nodes = store.walkFamily(root, 'node', charge);

  expect(await nodes.next()).toEqual({ done: false, value: first });
  expect(await nodes.next()).toEqual({ done: true, value: 'exhausted' });
  expect(charge).toHaveBeenCalledTimes(2);
  expect(store.recordReads).toBe(1);

  const edges = store.walkFamily(root, 'edge', charge);
  expect(await edges.next()).toEqual({ done: true, value: 'complete' });
  expect(charge).toHaveBeenCalledTimes(2);
  expect(store.recordReads).toBe(1);
});
