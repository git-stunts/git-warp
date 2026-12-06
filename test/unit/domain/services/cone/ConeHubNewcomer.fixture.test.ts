import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryLeaf from '../../../../../src/domain/retained/SelectionDirectoryLeaf.ts';
import SelectionDirectoryRoot from '../../../../../src/domain/retained/SelectionDirectoryRoot.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import type { ConeRecord } from '../../../../../src/domain/services/cone/ConeRecord.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import ConeRecordCborCodec from '../../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import { chunkOf, endsLeaf, writerAt } from '../../../../helpers/selectionLeafChunks.ts';

/*
 * Regression fixture for the hub-newcomer worst case (#816 ruling of
 * 2026-12-03), with the content-defined directory leaves of #1292 (#1281
 * C2). Under S2's rank pages a newcomer that sorts first rewrote every page
 * of each directory it joined; now it rewrites the one leaf it lands in, and
 * the root only when its own chunk is a boundary, whatever the number of
 * entries. Later stages must keep it green. Its 0/1/8 property-key loop
 * passes trivially here and does not discriminate the S3 bound (3D + Kb,
 * not KD + Kb); S3 must replace it with a case whose per-key directories the
 * listed writers already fill (#816 hub ruling).
 */

/** Listed writers in the small hub: the S2 figure of two full rank pages. */
const LISTED = 512;
/** Listed writers in the large hub: a newcomer makes the 4,097th entry, which only sync can bring (WARP_WRITER_LIMIT). */
const LISTED_LARGE = 4_096;
/** Listed writers sort after every newcomer candidate. */
const LISTED_OFFSET = 1_024;
const PROPERTY_KEYS = 8;
const CHUNK = 65_536;
const BLOCK = 1_024;

const listed = (index: number): string => writerAt(LISTED_OFFSET + index);
/** The first candidate that sorts before every listed writer and whose first two edge chunks are, or are not, boundaries. */
function newcomer(boundary: 'boundary' | 'interior'): string {
  for (let index = 0; index < LISTED_OFFSET; index += 1) {
    const writer = writerAt(index);
    const ends = [1, CHUNK + 1].map((counter) => endsLeaf(chunkOf(writer, counter, 'edge')));
    if (ends.every((end) => end === (boundary === 'boundary'))) {
      return writer;
    }
  }
  throw new RangeError(`no ${boundary} newcomer candidate`);
}
/** The newcomer of most cases: its first two edge chunks are no boundaries, so each join rewrites exactly one leaf. */
const NEWCOMER = newcomer('interior');

let shas = 0;
function entry(writer: string, ops: PatchOp[]): PatchEntry {
  shas += 1;
  return new PatchEntry({ patch: new Patch({ writer, lamport: shas, context: {}, ops }), sha: shas.toString(16).padStart(40, '0') });
}

const intoHub = (writer: string, counter: number, from = `n-${writer}`): EdgeAdd =>
  new EdgeAdd({ from, to: 'hub', label: 'cites', dot: new Dot(writer, counter) });

type Seed = { store: InMemoryConeRecordStore; root: ConeRoot };

/** An isolated fork of a seed that is folded once per file: tests write only to their own fork. */
async function forkOf(seed: Promise<Seed>): Promise<Seed> {
  const { store, root } = await seed;
  return { store: store.fork(), root };
}

/** The listed-hub seeds, one per writer count, each folded once per file. */
const listedSeeds = new Map<number, Promise<Seed>>();

/** A store holding the hub and `count` listed writers that each added one edge into it. */
async function listedHub(count = LISTED): Promise<Seed> {
  const seed = listedSeeds.get(count) ?? foldListedHub(count);
  listedSeeds.set(count, seed);
  return await forkOf(seed);
}

async function foldListedHub(count: number): Promise<Seed> {
  const store = new InMemoryConeRecordStore();
  const session = new ConeFoldSession({ store, root: ConeRoot.empty() });
  const fill = [entry(listed(1), [new NodeAdd('hub', new Dot(listed(1), 1))])];
  for (let index = 1; index <= count; index += 1) {
    fill.push(entry(listed(index), [intoHub(listed(index), 2)]));
  }
  for (const patch of fill) {
    expect(await ConeFold.fold(session, patch)).toBeInstanceOf(ConeFolded);
  }
  return { store, root: await session.commit() };
}

type DirectoryWrites = { root: ConeRoot; records: Map<string, number>; roots: Map<string, number>; blocks: Map<string, number> };

/**
 * Folds one patch as one write; returns the directory records (leaves and
 * roots), the roots alone and the selection blocks it wrote, counted by
 * index family and OR-Set.
 */
async function directoryRecordsOf(store: InMemoryConeRecordStore, root: ConeRoot, patch: PatchEntry, flushRecords?: number): Promise<DirectoryWrites> {
  const staged: ConeRecord[] = [];
  const write = store.writeRecords.bind(store);
  store.writeRecords = async (at, records) => {
    staged.push(...records);
    return await write(at, records);
  };
  const session = new ConeFoldSession({ store, root, ...(flushRecords === undefined ? {} : { flushRecords }) });
  expect(await ConeFold.fold(session, patch)).toBeInstanceOf(ConeFolded);
  const next = await session.commit();
  store.writeRecords = write;
  const counts = { records: new Map<string, number>(), roots: new Map<string, number>(), blocks: new Map<string, number>() };
  const count = (map: Map<string, number>, name: string): void => {
    map.set(name, (map.get(name) ?? 0) + 1);
  };
  for (const record of staged) {
    if (record instanceof SelectionDirectoryLeaf || record instanceof SelectionDirectoryRoot) {
      count(counts.records, `${record.index.toString()} ${record.set}`);
    }
    if (record instanceof SelectionDirectoryRoot) {
      count(counts.roots, `${record.index.toString()} ${record.set}`);
    }
    if (record instanceof OrdinalBitmapBlock) {
      count(counts.blocks, `${record.index.toString()} ${record.chunk.segment.kind}`);
    }
  }
  const sorted = (map: Map<string, number>): Map<string, number> => new Map([...map].sort(([left], [right]) => left.localeCompare(right)));
  return { root: next, records: sorted(counts.records), roots: sorted(counts.roots), blocks: sorted(counts.blocks) };
}

/** The newcomer already listed (live, its own out) through an edge into hub1 under `other`; then LISTED writers each add `src → hub2` under `cites`. */
function populatedIndexes(order: 'ascending' | 'descending' = 'ascending'): PatchEntry[] {
  const writers = Array.from({ length: LISTED }, (_unused, position) => position + 1);
  return [
    entry(listed(1), [new NodeAdd('hub2', new Dot(listed(1), 1))]),
    entry(NEWCOMER, [new EdgeAdd({ from: `n-${NEWCOMER}`, to: 'hub1', label: 'other', dot: new Dot(NEWCOMER, 1) })]),
    ...(order === 'ascending' ? writers : writers.reverse())
      .map((index) => entry(listed(index), [new EdgeAdd({ from: 'src', to: 'hub2', label: 'cites', dot: new Dot(listed(index), 2) })])),
  ];
}

/** The newcomer adds `src → hub2` under `cites` with dot `counter`. */
const joinEdge = (counter: number): PatchEntry => entry(NEWCOMER, [new EdgeAdd({ from: 'src', to: 'hub2', label: 'cites', dot: new Dot(NEWCOMER, counter) })]);
/** One leaf in each populated directory the join enters. */
const JOIN = new Map([['in/hub2 edge', 1], ['label/cites edge', 1], ['out/src edge', 1]]);
const NOTHING = new Map<string, number>();

/** Folds `patches` into `store` in one session, and keeps the latest record of each key for a reopen. */
async function foldAll(patches: readonly PatchEntry[], store = new InMemoryConeRecordStore()): Promise<{ store: InMemoryConeRecordStore; root: ConeRoot; records: Map<string, ConeRecord> }> {
  const records = new Map<string, ConeRecord>();
  const write = store.writeRecords.bind(store);
  store.writeRecords = async (at, written) => {
    written.forEach((record) => records.set(record.key().toString(), record));
    return await write(at, written);
  };
  const session = new ConeFoldSession({ store, root: ConeRoot.empty() });
  for (const patch of patches) {
    expect(await ConeFold.fold(session, patch)).toBeInstanceOf(ConeFolded);
  }
  const root = await session.commit();
  store.writeRecords = write;
  return { store, root, records };
}

let populatedSeed: Promise<Seed> | null = null;

/** The ascending populated indexes, folded in one session. */
async function populatedHub(): Promise<Seed> {
  populatedSeed ??= foldAll(populatedIndexes());
  return await forkOf(populatedSeed);
}

const properties = (count: number): NodePropSet[] =>
  Array.from({ length: count }, (_unused, key) => new NodePropSet('hub', `key-${String(key)}`, key));

describe('hub-newcomer regression fixture (#816, #1292)', () => {
  it('a newcomer that sorts first rewrites one leaf per listed directory, with 0, 1 or 8 property keys on the hub (S2 indexes none)', async () => {
    const expected = new Map([['in/hub edge', 1], ['label/cites edge', 1], ['live edge', 1], [`out/n-${NEWCOMER} edge`, 1]]);
    for (const keys of [0, 1, PROPERTY_KEYS]) {
      const { store, root } = await listedHub();
      const { records, roots } = await directoryRecordsOf(store, root, entry(NEWCOMER, [intoHub(NEWCOMER, 1), ...properties(keys)]));
      expect(records, `${String(keys)} property keys`).toEqual(expected);
      expect(roots).toEqual(NOTHING);
    }
  });

  it('a join writes the same leaves and roots at 512 entries and at 4,097 entries, for a newcomer whose chunk is or is not a boundary', async () => {
    const small = await listedHub(LISTED);
    const large = await listedHub(LISTED_LARGE);
    for (const writer of [newcomer('interior'), newcomer('boundary')]) {
      const join = entry(writer, [intoHub(writer, 1)]);
      const [atSmall, atLarge] = [await directoryRecordsOf(small.store, small.root, join), await directoryRecordsOf(large.store, large.root, join)];
      expect(atLarge.records, writer).toEqual(atSmall.records);
      expect(atLarge.roots, writer).toEqual(atSmall.roots);
      // Oracle: a join into a listed directory writes its leaf; a boundary chunk that sorts first ends a new leaf of
      // its own, which leaves the next leaf as it was, and adds itself to the root. Its own out directory is new.
      const boundary = endsLeaf(chunkOf(writer, 1, 'edge'));
      const own = boundary ? 3 : 1;
      expect(atLarge.records).toEqual(new Map([
        ['in/hub edge', boundary ? 2 : 1], ['label/cites edge', boundary ? 2 : 1], ['live edge', boundary ? 2 : 1], [`out/n-${writer} edge`, own],
      ]));
    }
  }, 300_000);

  it('later writes by a listed writer rewrite no directory record while they stay in its blocks of indexes where it already has entries', async () => {
    const hub = await listedHub();
    let { root } = await directoryRecordsOf(hub.store, hub.root, entry(NEWCOMER, [intoHub(NEWCOMER, 1)]));
    for (let counter = 2; counter <= 20; counter += 1) {
      const writer = counter % 2 === 0 ? NEWCOMER : listed(LISTED);
      const next = await directoryRecordsOf(hub.store, root, entry(writer, [intoHub(writer, counter + 2, 'n-shared'), ...properties(PROPERTY_KEYS)]));
      // Writes 2 and 3 enter `out/n-shared`, once per writer; nothing else moves.
      expect([...next.records.keys()].every((name) => name === 'out/n-shared edge'), `write ${String(counter)}`).toBe(true);
      expect(next.records.size, `write ${String(counter)}`).toBe(counter <= 3 ? 1 : 0);
      root = next.root;
    }
  });

  it('a listed writer\'s first edge into a populated hub or label rewrites one leaf of each directory it enters', async () => {
    const { store, root } = await populatedHub();
    // Its first edge from the populated `src` into the populated `hub2` under the populated `cites`, in the block it already holds.
    const join = await directoryRecordsOf(store, root, joinEdge(2));
    expect(join.records).toEqual(JOIN);
    // Control: the same writer's edge into hub2 from a fresh node under a fresh label rewrites one leaf of in/hub2 and starts two directories.
    const control = await directoryRecordsOf(store, root, entry(NEWCOMER, [new EdgeAdd({ from: 'n-fresh', to: 'hub2', label: 'fresh', dot: new Dot(NEWCOMER, 2) })]));
    expect(control.records).toEqual(new Map([['in/hub2 edge', 1], ['label/fresh edge', 1], ['out/n-fresh edge', 1]]));
  });

  it('charges the join once per writer, index and chunk: removal, re-add, flushes, reopen and rebuild do not charge it again', async () => {
    const { store, root } = await populatedHub();
    const joined = await directoryRecordsOf(store, root, joinEdge(2));
    // Remove the joined edge, then add it again with a new dot: its entries stay listed, so no directory moves.
    const removed = await directoryRecordsOf(store, joined.root, entry(NEWCOMER, [
      new EdgeRemove({ from: 'src', to: 'hub2', label: 'cites', observedDots: [Dot.encode(new Dot(NEWCOMER, 2))] }),
    ]));
    expect(removed.records).toEqual(NOTHING);
    const readded = await directoryRecordsOf(store, removed.root, joinEdge(3));
    expect(readded.records).toEqual(NOTHING);
    // A writer's re-add of an edge it already added changes only liveness (#1288): its first add-dot already represents it.
    expect(readded.blocks).toEqual(new Map([['live edge', 1]]));
    // A session that writes through after every staged record stages each leaf of the join once.
    const flushed = await populatedHub();
    expect((await directoryRecordsOf(flushed.store, flushed.root, joinEdge(2), 1)).records).toEqual(JOIN);
    // Reopen: every record through the CBOR codec into a fresh store; then rebuild the same history in another fold order.
    const codec = new ConeRecordCborCodec(new CborCodec());
    const history = await foldAll([...populatedIndexes(), joinEdge(2)]);
    const reopened = new InMemoryConeRecordStore();
    const reopenedRoot = await reopened.writeRecords(ConeRoot.empty(), [...history.records.values()].map((record) => codec.decode(codec.encode(record))));
    expect((await directoryRecordsOf(reopened, reopenedRoot, joinEdge(3))).records).toEqual(NOTHING);
    const rebuilt = await foldAll([...populatedIndexes('descending'), joinEdge(2)]);
    expect((await directoryRecordsOf(rebuilt.store, rebuilt.root, joinEdge(3))).records).toEqual(NOTHING);
    // A re-add of the same edge in a new chunk lands only in the liveness index: the adjacency and label entries stay with the first add-dot.
    const sameEdge = await directoryRecordsOf(store, readded.root, joinEdge(CHUNK + 1));
    expect(sameEdge.records).toEqual(new Map([['live edge', 1]]));
    // The unit is the chunk: the writer's first add-dot of another edge in that chunk is a new entry in each index it lands in.
    const otherEdge = await directoryRecordsOf(store, sameEdge.root, entry(NEWCOMER, [
      new EdgeAdd({ from: 'src', to: 'hub2', label: 'cites-too', dot: new Dot(NEWCOMER, CHUNK + 2) }),
    ]));
    expect(otherEdge.records).toEqual(new Map([['in/hub2 edge', 1], ['label/cites-too edge', 1], ['out/src edge', 1]]));
    expect((await directoryRecordsOf(store, otherEdge.root, joinEdge(CHUNK + 3))).records).toEqual(NOTHING);
  });

  it('charges a writer\'s first add-dot of an edge once: another writer\'s re-add is that writer\'s first touch and writes the three blocks once', async () => {
    const { store, root } = await populatedHub();
    // listed(1) already added src → hub2; the newcomer has not.
    const firstTouch = await directoryRecordsOf(store, root, joinEdge(2));
    expect(firstTouch.blocks).toEqual(new Map([['in/hub2 edge', 1], ['label/cites edge', 1], ['live edge', 1], ['out/src edge', 1]]));
    const again = await directoryRecordsOf(store, firstTouch.root, joinEdge(3));
    expect(again.blocks).toEqual(new Map([['live edge', 1]]));
    const listedAgain = await directoryRecordsOf(store, again.root, entry(listed(1), [
      new EdgeAdd({ from: 'src', to: 'hub2', label: 'cites', dot: new Dot(listed(1), 3) }),
    ]));
    expect(listedAgain.blocks).toEqual(new Map([['live edge', 1]]));
  });

  it('a listed writer entering a new block or a new chunk changes one leaf per directory', async () => {
    const hub = await listedHub();
    const { root } = await directoryRecordsOf(hub.store, hub.root, entry(NEWCOMER, [intoHub(NEWCOMER, 1)]));
    const block = await directoryRecordsOf(hub.store, root, entry(NEWCOMER, [intoHub(NEWCOMER, BLOCK + 1, 'n-block')]));
    expect(block.records).toEqual(new Map([['in/hub edge', 1], ['label/cites edge', 1], ['live edge', 1], ['out/n-block edge', 1]]));
    const chunk = await directoryRecordsOf(hub.store, block.root, entry(NEWCOMER, [intoHub(NEWCOMER, CHUNK + 1, 'n-chunk')]));
    expect(chunk.records).toEqual(new Map([['in/hub edge', 1], ['label/cites edge', 1], ['live edge', 1], ['out/n-chunk edge', 1]]));
    // Its re-add of the first edge in a new block changes only liveness.
    const readd = await directoryRecordsOf(hub.store, chunk.root, entry(NEWCOMER, [intoHub(NEWCOMER, CHUNK + BLOCK + 1)]));
    expect(readd.records).toEqual(new Map([['live edge', 1]]));
  });
});
