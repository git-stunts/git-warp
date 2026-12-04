import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryPage, { SELECTION_DIRECTORY_PAGE_SIZE } from '../../../../../src/domain/retained/SelectionDirectoryPage.ts';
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

/*
 * Regression fixture for the hub-newcomer worst case (#816 ruling of
 * 2026-12-03). Later stages must keep it green. Its 0/1/8 property-key
 * loop passes trivially in S2 and does not discriminate the S3 bound
 * (3D + Kb, not KD + Kb); S3 must replace it with a case whose per-key
 * directories the listed writers already fill (#816 hub ruling).
 */

/** Listed writers: two full directory pages, so the newcomer's entry makes a third and shifts every entry. */
const LISTED = 2 * SELECTION_DIRECTORY_PAGE_SIZE;
const PAGES_AFTER_NEWCOMER = Math.ceil((LISTED + 1) / SELECTION_DIRECTORY_PAGE_SIZE);
const PROPERTY_KEYS = 8;
const CHUNK = 65_536;
const BLOCK = 1_024;

/** A writer id of the generated form that sorts at `index`; index 0 sorts before every listed writer. */
const writerAt = (index: number): string => `w_${index.toString(32).padStart(26, '0')}`;
const NEWCOMER = writerAt(0);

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

let listedSeed: Promise<Seed> | null = null;

/** A store holding the hub and LISTED writers that each added one edge into it. */
async function listedHub(): Promise<Seed> {
  listedSeed ??= foldListedHub();
  return await forkOf(listedSeed);
}

async function foldListedHub(): Promise<Seed> {
  const store = new InMemoryConeRecordStore();
  const session = new ConeFoldSession({ store, root: ConeRoot.empty() });
  const fill = [entry(writerAt(1), [new NodeAdd('hub', new Dot(writerAt(1), 1))])];
  for (let index = 1; index <= LISTED; index += 1) {
    fill.push(entry(writerAt(index), [intoHub(writerAt(index), 2)]));
  }
  for (const patch of fill) {
    expect(await ConeFold.fold(session, patch)).toBeInstanceOf(ConeFolded);
  }
  return { store, root: await session.commit() };
}

/** Folds one patch as one write; returns the directory pages and the selection blocks it wrote, counted by index family and OR-Set. */
async function directoryPagesOf(
  store: InMemoryConeRecordStore, root: ConeRoot, patch: PatchEntry, flushRecords?: number,
): Promise<{ root: ConeRoot; pages: Map<string, number>; blocks: Map<string, number> }> {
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
  const pages = new Map<string, number>();
  const blocks = new Map<string, number>();
  for (const record of staged) {
    if (record instanceof SelectionDirectoryPage) {
      const name = `${record.index.toString()} ${record.set}`;
      pages.set(name, (pages.get(name) ?? 0) + 1);
    }
    if (record instanceof OrdinalBitmapBlock) {
      const name = `${record.index.toString()} ${record.chunk.segment.kind}`;
      blocks.set(name, (blocks.get(name) ?? 0) + 1);
    }
  }
  const sorted = (counts: Map<string, number>): Map<string, number> => new Map([...counts].sort(([left], [right]) => left.localeCompare(right)));
  return { root: next, pages: sorted(pages), blocks: sorted(blocks) };
}

/** The writer that sorts first, already listed (live, its own out) through an edge into hub1 under `other`; then LISTED writers each add `src → hub2` under `cites`. */
function populatedIndexes(order: 'ascending' | 'descending' = 'ascending'): PatchEntry[] {
  const listed = Array.from({ length: LISTED }, (_unused, position) => position + 1);
  return [
    entry(writerAt(1), [new NodeAdd('hub2', new Dot(writerAt(1), 1))]),
    entry(NEWCOMER, [new EdgeAdd({ from: `n-${NEWCOMER}`, to: 'hub1', label: 'other', dot: new Dot(NEWCOMER, 1) })]),
    ...(order === 'ascending' ? listed : listed.reverse())
      .map((index) => entry(writerAt(index), [new EdgeAdd({ from: 'src', to: 'hub2', label: 'cites', dot: new Dot(writerAt(index), 2) })])),
  ];
}

/** The writer that sorts first adds `src → hub2` under `cites` with dot `counter`. */
const joinEdge = (counter: number): PatchEntry => entry(NEWCOMER, [new EdgeAdd({ from: 'src', to: 'hub2', label: 'cites', dot: new Dot(NEWCOMER, counter) })]);
const JOIN_PAGES = new Map([['in/hub2 edge', PAGES_AFTER_NEWCOMER], ['label/cites edge', PAGES_AFTER_NEWCOMER], ['out/src edge', PAGES_AFTER_NEWCOMER]]);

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

describe('hub-newcomer regression fixture (#816)', () => {
  it('a newcomer that sorts first rewrites three whole directories, with 0, 1 or 8 property keys on the hub (S2 indexes none)', async () => {
    const expected = new Map([
      [`in/hub edge`, PAGES_AFTER_NEWCOMER], [`label/cites edge`, PAGES_AFTER_NEWCOMER], [`live edge`, PAGES_AFTER_NEWCOMER], [`out/n-${NEWCOMER} edge`, 1],
    ]);
    for (const keys of [0, 1, PROPERTY_KEYS]) {
      const { store, root } = await listedHub();
      const { pages } = await directoryPagesOf(store, root, entry(NEWCOMER, [intoHub(NEWCOMER, 1), ...properties(keys)]));
      expect(pages, `${String(keys)} property keys`).toEqual(expected);
    }
  });

  it('later writes by a listed writer rewrite no directory page while they stay in its blocks of indexes where it already has entries', async () => {
    const listed = await listedHub();
    let { root } = await directoryPagesOf(listed.store, listed.root, entry(NEWCOMER, [intoHub(NEWCOMER, 1)]));
    for (let counter = 2; counter <= 20; counter += 1) {
      const writer = counter % 2 === 0 ? NEWCOMER : writerAt(LISTED);
      const next = await directoryPagesOf(listed.store, root, entry(writer, [intoHub(writer, counter + 2, 'n-shared'), ...properties(PROPERTY_KEYS)]));
      const ownOut = counter <= 3 ? 1 : 0;
      expect([...next.pages.values()].reduce((sum, count) => sum + count, 0), `write ${String(counter)}`).toBe(ownOut);
      root = next.root;
    }
  });

  it('a listed writer\'s first edge into a populated hub or label rewrites that directory from its entry onward', async () => {
    const { store, root } = await populatedHub();
    // Its first edge from the populated `src` into the populated `hub2` under the populated `cites`, in the block it already holds.
    const join = await directoryPagesOf(store, root, joinEdge(2));
    expect(join.pages).toEqual(JOIN_PAGES);
    // Control: the same writer's edge into hub2 from a fresh node under a fresh label rewrites only in/hub2 whole.
    const control = await directoryPagesOf(store, root, entry(NEWCOMER, [new EdgeAdd({ from: 'n-fresh', to: 'hub2', label: 'fresh', dot: new Dot(NEWCOMER, 2) })]));
    expect(control.pages).toEqual(new Map([['in/hub2 edge', PAGES_AFTER_NEWCOMER], ['label/fresh edge', 1], ['out/n-fresh edge', 1]]));
  });

  it('charges the join once per writer, index and chunk: removal, re-add, flushes, reopen and rebuild do not charge it again', async () => {
    const NOTHING = new Map<string, number>();
    const { store, root } = await populatedHub();
    const joined = await directoryPagesOf(store, root, joinEdge(2));
    // Remove the joined edge, then add it again with a new dot: its entries stay listed, so no directory moves.
    const removed = await directoryPagesOf(store, joined.root, entry(NEWCOMER, [
      new EdgeRemove({ from: 'src', to: 'hub2', label: 'cites', observedDots: [Dot.encode(new Dot(NEWCOMER, 2))] }),
    ]));
    expect(removed.pages).toEqual(NOTHING);
    const readded = await directoryPagesOf(store, removed.root, joinEdge(3));
    expect(readded.pages).toEqual(NOTHING);
    // A writer's re-add of an edge it already added changes only liveness (#1288): its first add-dot already represents it.
    expect(readded.blocks).toEqual(new Map([['live edge', 1]]));
    // A session that writes through after every staged record stages each page of the join once.
    const flushed = await populatedHub();
    expect((await directoryPagesOf(flushed.store, flushed.root, joinEdge(2), 1)).pages).toEqual(JOIN_PAGES);
    // Reopen: every record through the CBOR codec into a fresh store; then rebuild the same history in another fold order.
    const codec = new ConeRecordCborCodec(new CborCodec());
    const history = await foldAll([...populatedIndexes(), joinEdge(2)]);
    const reopened = new InMemoryConeRecordStore();
    const reopenedRoot = await reopened.writeRecords(ConeRoot.empty(), [...history.records.values()].map((record) => codec.decode(codec.encode(record))));
    expect((await directoryPagesOf(reopened, reopenedRoot, joinEdge(3))).pages).toEqual(NOTHING);
    const rebuilt = await foldAll([...populatedIndexes('descending'), joinEdge(2)]);
    expect((await directoryPagesOf(rebuilt.store, rebuilt.root, joinEdge(3))).pages).toEqual(NOTHING);
    // A re-add of the same edge in a new chunk lands only in the liveness index: the adjacency and label entries stay with the first add-dot.
    const sameEdge = await directoryPagesOf(store, readded.root, joinEdge(CHUNK + 1));
    expect(sameEdge.pages).toEqual(new Map([['live edge', PAGES_AFTER_NEWCOMER]]));
    // The unit is the chunk: the writer's first add-dot of another edge in that chunk is a new entry in each index it lands in.
    const otherEdge = await directoryPagesOf(store, sameEdge.root, entry(NEWCOMER, [
      new EdgeAdd({ from: 'src', to: 'hub2', label: 'cites-too', dot: new Dot(NEWCOMER, CHUNK + 2) }),
    ]));
    expect(otherEdge.pages).toEqual(new Map([['in/hub2 edge', PAGES_AFTER_NEWCOMER], ['label/cites-too edge', 1], ['out/src edge', PAGES_AFTER_NEWCOMER]]));
    expect((await directoryPagesOf(store, otherEdge.root, joinEdge(CHUNK + 3))).pages).toEqual(NOTHING);
  });

  it('charges a writer\'s first add-dot of an edge once: another writer\'s re-add is that writer\'s first touch and writes the three blocks once', async () => {
    const { store, root } = await populatedHub();
    // writerAt(1) already added src → hub2; the writer that sorts first has not.
    const firstTouch = await directoryPagesOf(store, root, joinEdge(2));
    expect(firstTouch.blocks).toEqual(new Map([['in/hub2 edge', 1], ['label/cites edge', 1], ['live edge', 1], ['out/src edge', 1]]));
    const again = await directoryPagesOf(store, firstTouch.root, joinEdge(3));
    expect(again.blocks).toEqual(new Map([['live edge', 1]]));
    const listedAgain = await directoryPagesOf(store, again.root, entry(writerAt(1), [
      new EdgeAdd({ from: 'src', to: 'hub2', label: 'cites', dot: new Dot(writerAt(1), 3) }),
    ]));
    expect(listedAgain.blocks).toEqual(new Map([['live edge', 1]]));
  });

  it('a listed writer entering a new block changes one page per directory, and a new chunk rewrites from its entry onward', async () => {
    const listed = await listedHub();
    const { root } = await directoryPagesOf(listed.store, listed.root, entry(NEWCOMER, [intoHub(NEWCOMER, 1)]));
    const block = await directoryPagesOf(listed.store, root, entry(NEWCOMER, [intoHub(NEWCOMER, BLOCK + 1, 'n-block')]));
    expect(block.pages).toEqual(new Map([['in/hub edge', 1], ['label/cites edge', 1], ['live edge', 1], ['out/n-block edge', 1]]));
    const chunk = await directoryPagesOf(listed.store, block.root, entry(NEWCOMER, [intoHub(NEWCOMER, CHUNK + 1, 'n-chunk')]));
    expect(chunk.pages).toEqual(new Map([
      ['in/hub edge', PAGES_AFTER_NEWCOMER], ['label/cites edge', PAGES_AFTER_NEWCOMER], ['live edge', PAGES_AFTER_NEWCOMER], ['out/n-chunk edge', 1],
    ]));
    // Its re-add of the first edge in a new block changes only liveness.
    const readd = await directoryPagesOf(listed.store, chunk.root, entry(NEWCOMER, [intoHub(NEWCOMER, CHUNK + BLOCK + 1)]));
    expect(readd.pages).toEqual(new Map([['live edge', 1]]));
  });
});
