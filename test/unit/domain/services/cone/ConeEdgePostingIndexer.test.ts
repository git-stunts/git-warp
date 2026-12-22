import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import EdgePostingAddress from '../../../../../src/domain/retained/EdgePostingAddress.ts';
import EdgePostingBranch from '../../../../../src/domain/retained/EdgePostingBranch.ts';
import EdgePostingBucket from '../../../../../src/domain/retained/EdgePostingBucket.ts';
import EdgePostingEntry from '../../../../../src/domain/retained/EdgePostingEntry.ts';
import EdgePostingList from '../../../../../src/domain/retained/EdgePostingList.ts';
import SelectionDirectoryLayout from '../../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import ConeDirectoryCapacityObstruction from '../../../../../src/domain/services/cone/ConeDirectoryCapacityObstruction.ts';
import ConeEdgeRecord from '../../../../../src/domain/services/cone/ConeEdgeRecord.ts';
import { readPostingNode, requirePostingNode } from '../../../../../src/domain/services/cone/ConeEdgePostingNodes.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import type { ConeRecord } from '../../../../../src/domain/services/cone/ConeRecord.ts';
import type ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRecordOverBound from '../../../../../src/domain/services/cone/ConeRecordOverBound.ts';
import ConeRecordSnapshot from '../../../../../src/domain/services/cone/ConeRecordSnapshot.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import { encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgePropSet from '../../../../../src/domain/types/ops/EdgePropSet.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import { compareStrings } from '../../../../../src/domain/utils/StringComparison.ts';
import ConeRecordCborCodec from '../../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';

const codec = new ConeRecordCborCodec(new CborCodec());
const NARROW = new SelectionDirectoryLayout(2);
const OUT_A_LINKS = new EdgePostingList({ direction: 'out', subject: 'a', label: 'links' });
const OUT_A = new EdgePostingList({ direction: 'out', subject: 'a', label: null });
const CORRUPT = { code: 'E_CONE_RECORD_CORRUPT' };
let shas = 0;

function entry(writer: string, ops: PatchOp[]): PatchEntry {
  shas += 1;
  return new PatchEntry({ patch: new Patch({ writer, lamport: shas, context: {}, ops }), sha: shas.toString(16).padStart(40, '0') });
}

type FoldOptions = { readonly root?: ConeRoot; readonly directory?: SelectionDirectoryLayout };

async function foldEach(store: InMemoryConeRecordStore, entries: readonly PatchEntry[], options: FoldOptions = {}) {
  const session = new ConeFoldSession({ store, root: options.root ?? ConeRoot.empty(), ...options });
  const outcomes: Awaited<ReturnType<typeof ConeFold.fold>>[] = [];
  for (const patchEntry of entries) {
    outcomes.push(await ConeFold.fold(session, patchEntry));
  }
  return { root: await session.commit(), outcomes };
}

async function foldAll(store: InMemoryConeRecordStore, entries: readonly PatchEntry[], options: FoldOptions = {}): Promise<ConeRoot> {
  const { root, outcomes } = await foldEach(store, entries, options);
  for (const outcome of outcomes) {
    if (!(outcome instanceof ConeFolded)) {
      throw new TypeError(`fold was obstructed: ${outcome.describe()}`);
    }
  }
  return root;
}

const add = (from: string, to: string, label: string, writer: string, counter: number): EdgeAdd =>
  new EdgeAdd({ from, to, label, dot: new Dot(writer, counter) });
const remove = (from: string, to: string, label: string, dots: readonly Dot[]): EdgeRemove =>
  new EdgeRemove({ from, to, label, observedDots: dots.map((dot) => Dot.encode(dot)) });

const postingRecords = (store: InMemoryConeRecordStore, root: ConeRoot): ConeRecord[] =>
  store.allRecords(root).filter((record) => String(record.key().family) === 'posting');
/** Every stored posting record as its encoded bytes, by key: the exact persisted form. */
const encodedPostings = (store: InMemoryConeRecordStore, root: ConeRoot): [string, string][] =>
  postingRecords(store, root).map((record): [string, string] => [record.key().toString(), codec.encode(record).join(',')])
    .sort(([left], [right]) => compareStrings(left, right));

type Walked = { readonly entries: string[]; readonly keys: string[]; readonly bytes: string[]; depth: number };

/** Walks one list from its root in digit order: its entries as `from>to>label:state`, and every record it opened. */
async function walk(store: InMemoryConeRecordStore, root: ConeRoot, list: EdgePostingList, layout = SelectionDirectoryLayout.CURRENT): Promise<Walked> {
  const walked: Walked = { entries: [], keys: [], bytes: [], depth: 0 };
  const open = async (address: EdgePostingAddress, expected: { entries: number; live: number } | null, depth: number): Promise<void> => {
    const snapshot = await store.readRecords(root, [address.key()]);
    const node = expected === null ? readPostingNode(snapshot, address) : requirePostingNode(snapshot, address, expected);
    if (node === null) {
      return;
    }
    walked.keys.push(address.key().toString());
    walked.bytes.push(codec.encode(node).join(','));
    walked.depth = Math.max(walked.depth, depth);
    if (node instanceof EdgePostingBucket) {
      walked.entries.push(...node.entries.map((listed) => `${listed.edgeKey.replaceAll('\0', '>')}:${listed.live ? 'live' : 'dead'}`));
      return;
    }
    for (const digit of node.digits()) {
      await open(node.fork.child(digit), { entries: node.entriesAt(digit), live: node.liveAt(digit) }, depth + 1);
    }
  };
  await open(EdgePostingAddress.root(list, layout), null, 1);
  return walked;
}

const shown = (from: string, to: string, label: string, state: 'live' | 'dead'): string => `${from}>${to}>${label}:${state}`;

describe('edge posting substrate (#1437)', () => {
  it('lists a folded edge in the four posting lists that hold it', async () => {
    const store = new InMemoryConeRecordStore();
    const root = await foldAll(store, [entry('w1', [
      new NodeAdd('a', new Dot('w1', 1)),
      new NodeAdd('b', new Dot('w1', 2)),
      add('a', 'b', 'links', 'w1', 3),
    ])]);

    // (out, a, links), (out, a), (in, b, links) and (in, b): one root record each.
    expect(postingRecords(store, root)).toHaveLength(4);
    for (const list of EdgePostingList.holding(encodeEdgeKey('a', 'b', 'links'))) {
      expect((await walk(store, root, list)).entries).toEqual([shown('a', 'b', 'links', 'live')]);
    }
  });

  it('reads each list in edge key order, with every label or with one', async () => {
    const store = new InMemoryConeRecordStore();
    const root = await foldAll(store, [entry('w1', [
      add('a', 'c', 'links', 'w1', 1), add('a', 'b', 'tags', 'w1', 2), add('a', 'bb', 'links', 'w1', 3),
      add('a', 'b', 'links', 'w1', 4), add('z', 'a', 'links', 'w1', 5), add('a', 'a', 'links', 'w1', 6),
    ])]);

    expect((await walk(store, root, OUT_A)).entries).toEqual([
      shown('a', 'a', 'links', 'live'), shown('a', 'b', 'links', 'live'), shown('a', 'b', 'tags', 'live'),
      shown('a', 'bb', 'links', 'live'), shown('a', 'c', 'links', 'live'),
    ]);
    expect((await walk(store, root, OUT_A_LINKS)).entries).toEqual([
      shown('a', 'a', 'links', 'live'), shown('a', 'b', 'links', 'live'), shown('a', 'bb', 'links', 'live'), shown('a', 'c', 'links', 'live'),
    ]);
    expect((await walk(store, root, new EdgePostingList({ direction: 'in', subject: 'a', label: null }))).entries).toEqual([
      shown('a', 'a', 'links', 'live'), shown('z', 'a', 'links', 'live'),
    ]);
    expect((await walk(store, root, new EdgePostingList({ direction: 'out', subject: 'a', label: 'none' }))).entries).toEqual([]);
  });

  it('keeps a removed edge listed as dead, and lists it live again when it is added again', async () => {
    const store = new InMemoryConeRecordStore();
    const added = await foldAll(store, [entry('w1', [add('a', 'b', 'links', 'w1', 1), add('a', 'c', 'links', 'w1', 2)])]);
    const removed = await foldAll(store, [entry('w2', [remove('a', 'b', 'links', [new Dot('w1', 1)])])], { root: added });
    const readded = await foldAll(store, [entry('w2', [add('a', 'b', 'links', 'w2', 1)])], { root: removed });

    expect((await walk(store, removed, OUT_A_LINKS)).entries).toEqual([shown('a', 'b', 'links', 'dead'), shown('a', 'c', 'links', 'live')]);
    expect((await walk(store, removed, new EdgePostingList({ direction: 'in', subject: 'b', label: null }))).entries).toEqual([shown('a', 'b', 'links', 'dead')]);
    expect((await walk(store, readded, OUT_A_LINKS)).entries).toEqual([shown('a', 'b', 'links', 'live'), shown('a', 'c', 'links', 'live')]);
    expect((await walk(store, added, OUT_A_LINKS)).entries).toEqual([shown('a', 'b', 'links', 'live'), shown('a', 'c', 'links', 'live')]);
  });

  it('lists an edge whose remove folds before its add as dead, and does not list an edge that has no add dot', async () => {
    const store = new InMemoryConeRecordStore();
    const removeFirst = await foldAll(store, [entry('w2', [remove('a', 'b', 'links', [new Dot('w1', 1)])])]);
    const thenAdded = await foldAll(store, [entry('w1', [add('a', 'b', 'links', 'w1', 1)])], { root: removeFirst });

    expect(postingRecords(store, removeFirst)).toEqual([]);
    expect((await walk(store, thenAdded, OUT_A_LINKS)).entries).toEqual([shown('a', 'b', 'links', 'dead')]);
  });

  it('writes no posting record for a patch that moves neither the listing nor the liveness of an edge', async () => {
    const store = new InMemoryConeRecordStore();
    const added = await foldAll(store, [entry('w1', [add('a', 'b', 'links', 'w1', 1)])]);
    const removed = await foldAll(store, [entry('w2', [remove('a', 'b', 'links', [new Dot('w1', 1)])])], { root: added });
    const before = { added: encodedPostings(store, added), removed: encodedPostings(store, removed) };

    const quiet = await foldAll(store, [
      entry('w1', [add('a', 'b', 'links', 'w1', 2)]),
      entry('w3', [add('a', 'b', 'links', 'w3', 1)]),
      entry('w1', [new EdgePropSet({ from: 'a', to: 'b', label: 'links', key: 'weight', value: 1 })]),
    ], { root: added });
    const stillDead = await foldAll(store, [entry('w3', [remove('a', 'b', 'links', [new Dot('w1', 1)])])], { root: removed });

    expect(before.added).not.toEqual(before.removed);
    expect(encodedPostings(store, quiet)).toEqual(before.added);
    expect(encodedPostings(store, stillDead)).toEqual(before.removed);
  });
});

describe('edge posting list shape (#1437)', () => {
  const others = ['b', 'bb', 'bbb', 'c', 'ca', 'd', 'da', 'db', 'dc', 'e', 'x'.repeat(30), `${'x'.repeat(30)}y`, '\ud83d', '\ud83d\ude00', 'B'];
  const labelAt = (position: number): string => (position % 3 === 0 ? 'tags' : 'links');
  /** One patch per edge, each by its own writer, so any fold order is a valid history. */
  const patches = (): PatchEntry[] => others.map((other, position) => entry(`p${String(position)}`, [add('a', other, labelAt(position), `p${String(position)}`, 1)]));
  const expected = (label: string | null): string[] => others
    .map((other, position) => ({ other, label: labelAt(position) }))
    .filter((edge) => label === null || edge.label === label)
    .map((edge) => encodeEdgeKey('a', edge.other, edge.label)).sort(compareStrings)
    .map((key) => `${key.replaceAll('\0', '>')}:live`);

  it('forks a list past its bucket capacity and still reads it in edge key order', async () => {
    const store = new InMemoryConeRecordStore();
    const root = await foldAll(store, patches(), { directory: NARROW });
    const every = await walk(store, root, OUT_A, NARROW);
    const links = await walk(store, root, OUT_A_LINKS, NARROW);

    expect(every.entries).toEqual(expected(null));
    expect(links.entries).toEqual(expected('links'));
    expect(every.depth).toBeGreaterThan(2);
    const records = postingRecords(store, root);
    expect(records.some((record) => record instanceof EdgePostingBranch)).toBe(true);
    expect(records.every((record) => !(record instanceof EdgePostingBucket) || record.entries.length <= 2)).toBe(true);
  });

  it('writes the same records in every fold order, one patch at a time or all in one patch', async () => {
    const all = patches();
    const mixed = all.flatMap((_patch, position) => {
      const picked = all[(position * 7) % all.length];
      return picked === undefined ? [] : [picked];
    });
    const atOnce = entry('w1', others.map((other, position) => add('a', other, labelAt(position), 'w1', position + 1)));
    const results: [string, string][][] = [];
    for (const order of [all, [...all].reverse(), mixed, [atOnce]]) {
      const store = new InMemoryConeRecordStore();
      results.push(encodedPostings(store, await foldAll(store, order, { directory: NARROW })));
    }

    expect(new Set(mixed).size).toBe(all.length);
    expect(results[0]?.length).toBeGreaterThan(8);
    for (const result of results) {
      expect(result).toEqual(results[0]);
    }
  });

  it('writes the same records whichever of a concurrent remove and add folds first', async () => {
    const added = entry('w1', [add('a', 'b', 'links', 'w1', 1), add('a', 'c', 'links', 'w1', 2), add('a', 'd', 'links', 'w1', 3)]);
    const removed = entry('w2', [remove('a', 'b', 'links', [new Dot('w1', 1)]), remove('a', 'c', 'links', [new Dot('w1', 2)])]);
    const again = entry('w3', [add('a', 'b', 'links', 'w3', 1)]);
    const orders = [[added, removed, again], [added, again, removed], [again, added, removed], [removed, again, added], [removed, added, again], [again, removed, added]];

    const results: { postings: [string, string][]; links: string[] }[] = [];
    for (const order of orders) {
      const store = new InMemoryConeRecordStore();
      const root = await foldAll(store, order, { directory: NARROW });
      results.push({ postings: encodedPostings(store, root), links: (await walk(store, root, OUT_A_LINKS, NARROW)).entries });
    }

    expect(results[0]?.links).toEqual([shown('a', 'b', 'links', 'live'), shown('a', 'c', 'links', 'dead'), shown('a', 'd', 'links', 'live')]);
    for (const result of results) {
      expect(result).toEqual(results[0]);
    }
  });

  it('keeps the counts of every fork equal to the edges and live edges below it', async () => {
    const store = new InMemoryConeRecordStore();
    const added = await foldAll(store, patches(), { directory: NARROW });
    const root = await foldAll(store, [entry('w2', [
      remove('a', 'bb', 'links', [new Dot('p1', 1)]), remove('a', 'd', 'links', [new Dot('p5', 1)]), remove('a', 'e', 'tags', [new Dot('p9', 1)]),
    ])], { root: added, directory: NARROW });

    // `walk` opens every child with the counts its fork gives it, and refuses a difference.
    const every = await walk(store, root, OUT_A, NARROW);
    const address = EdgePostingAddress.root(OUT_A, NARROW);
    const top = readPostingNode(await store.readRecords(root, [address.key()]), address);
    expect(every.entries.filter((listed) => listed.endsWith(':dead'))).toEqual([
      shown('a', 'bb', 'links', 'dead'), shown('a', 'd', 'links', 'dead'), shown('a', 'e', 'tags', 'dead'),
    ]);
    expect([top?.entryCount, top?.liveCount]).toEqual([others.length, others.length - 3]);
  });

  it('moves a fork one level down when a new edge leaves its prefix early, and leaves no record behind', async () => {
    const deep = (): PatchEntry[] => ['xxxxa', 'xxxxb', 'xxxxc'].map((other, position) => entry(`p${String(position)}`, [add('a', other, 'links', `p${String(position)}`, 1)]));
    const early = (): PatchEntry => entry('w2', [add('a', 'b', 'links', 'w2', 1), add('a', 'xxxxd', 'links', 'w2', 2)]);
    const store = new InMemoryConeRecordStore();
    const before = await foldAll(store, deep(), { directory: NARROW });
    const after = await foldAll(store, [early()], { root: before, directory: NARROW });
    const rebuilt = new InMemoryConeRecordStore();
    const rebuiltRoot = await foldAll(rebuilt, [early(), ...deep()], { directory: NARROW });

    const address = EdgePostingAddress.root(OUT_A_LINKS, NARROW);
    const oldTop = readPostingNode(await store.readRecords(before, [address.key()]), address);
    const newTop = readPostingNode(await store.readRecords(after, [address.key()]), address);
    expect(oldTop instanceof EdgePostingBranch && newTop instanceof EdgePostingBranch && newTop.fork.path.length < oldTop.fork.path.length).toBe(true);
    expect((await walk(store, after, OUT_A_LINKS, NARROW)).entries).toEqual(
      ['b', 'xxxxa', 'xxxxb', 'xxxxc', 'xxxxd'].map((other) => shown('a', other, 'links', 'live')),
    );
    expect(encodedPostings(store, after)).toEqual(encodedPostings(rebuilt, rebuiltRoot));
  });
});

describe('edge posting lists and hidden adjacency (#1437)', () => {
  type HiddenEdge = (tag: string, position: number) => readonly [string, string, string];
  const hidden = (count: number, writer: string, first: number, edge: HiddenEdge): PatchOp[] =>
    Array.from({ length: count }, (_unused, position) => add(...edge(writer, position), writer, first + position));

  /** Two visible `links` edges from `a`, with `count` hidden edges between their dots and `count` more from each of three other writers. */
  async function graph(count: number, edge: HiddenEdge): Promise<{ readonly store: InMemoryConeRecordStore; readonly root: ConeRoot }> {
    const store = new InMemoryConeRecordStore();
    const root = await foldAll(store, [
      entry('w1', [add('a', 'b', 'links', 'w1', 1), ...hidden(count, 'w1', 2, edge), add('a', 'c', 'links', 'w1', count + 2)]),
      ...['h1', 'h2', 'h3'].map((writer) => entry(writer, hidden(count, writer, 1, edge))),
    ]);
    return { store, root };
  }

  it.each([
    ['another label at the subject', [OUT_A_LINKS], (tag: string, position: number) => ['a', 'd', `hidden-${tag}-${String(position)}`] as const],
    ['the other direction at the subject', [OUT_A_LINKS, OUT_A], (tag: string, position: number) => [`d-${tag}-${String(position)}`, 'a', 'links'] as const],
    ['a node one step further', [OUT_A_LINKS, OUT_A], (tag: string, position: number) => ['b', `d-${tag}-${String(position)}`, 'links'] as const],
  ] as const)('opens the same records of a list when hidden edges differ in %s', async (_name, lists, edge) => {
    for (const list of lists) {
      const walks: Walked[] = [];
      for (const count of [0, 1, 40, 300]) {
        const { store, root } = await graph(count, edge);
        walks.push(await walk(store, root, list));
      }

      expect(walks[0]?.entries).toEqual([shown('a', 'b', 'links', 'live'), shown('a', 'c', 'links', 'live')]);
      for (const walked of walks) {
        expect(walked).toEqual(walks[0]);
      }
    }
  });
});

describe('edge posting fold guards (#1437)', () => {
  /** A store whose reads lose or replace posting records, as a corrupt trie would. */
  class TamperedStore extends InMemoryConeRecordStore {
    tamper: (record: ConeRecord) => ConeRecord | null = (record) => record;

    override async readRecords(root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
      const stored = await super.readRecords(root, keys);
      return new ConeRecordSnapshot(stored.records().flatMap((record) => {
        const seen = this.tamper(record);
        return seen === null ? [] : [seen];
      }));
    }
  }

  const grown = async (store: InMemoryConeRecordStore): Promise<ConeRoot> => await foldAll(store, [
    entry('w1', ['b', 'c', 'd', 'e', 'f'].map((other, position) => add('a', other, 'links', 'w1', position + 1))),
  ], { directory: NARROW });
  const removeB = (): PatchEntry => entry('w2', [remove('a', 'b', 'links', [new Dot('w1', 1)])]);

  it('refuses a fold when a list does not name an edge that its record says it listed', async () => {
    const store = new TamperedStore();
    const root = await grown(store);
    store.tamper = (record) => (String(record.key().family) === 'posting' ? null : record);

    await expect(foldEach(store, [removeB()], { root, directory: NARROW })).rejects.toMatchObject({
      ...CORRUPT, message: 'Edge posting list disagrees with the edge record about a listed edge',
    });
  });

  it('refuses a fold when a list already names an edge that its record says is new', async () => {
    const store = new InMemoryConeRecordStore();
    const root = await grown(store);
    const onlyPostings = await store.writeRecords(ConeRoot.empty(), postingRecords(store, root));

    await expect(foldEach(store, [entry('w1', [add('a', 'b', 'links', 'w1', 1)])], { root: onlyPostings, directory: NARROW })).rejects.toMatchObject({
      ...CORRUPT, message: 'Edge posting list disagrees with the edge record about a listed edge',
    });
  });

  it('refuses a fold when a fork names a child whose record is absent', async () => {
    const store = new TamperedStore();
    const root = await grown(store);
    store.tamper = (record) => (record instanceof EdgePostingBucket && record.address.path !== '' ? null : record);

    await expect(foldEach(store, [removeB()], { root, directory: NARROW })).rejects.toMatchObject({
      ...CORRUPT, message: 'Edge posting branch names a child whose record is absent',
    });
  });

  it('refuses a fold when a child holds other counts than its fork gives it', async () => {
    const store = new TamperedStore();
    const root = await grown(store);
    store.tamper = (record) => (record instanceof EdgePostingBucket && record.address.path !== ''
      ? new EdgePostingBucket(record.address, record.entries.map((listed) => new EdgePostingEntry({ edgeKey: listed.edgeKey, live: false })))
      : record);

    await expect(foldEach(store, [removeB()], { root, directory: NARROW })).rejects.toMatchObject({
      ...CORRUPT, message: 'Edge posting child counts differ from its branch',
    });
  });

  it('refuses a child that holds another number of edges than its fork gives it, with the same number of live edges', () => {
    const address = EdgePostingAddress.root(OUT_A_LINKS, NARROW);
    const child = new EdgePostingBucket(address, [
      new EdgePostingEntry({ edgeKey: encodeEdgeKey('a', 'b', 'links'), live: true }),
      new EdgePostingEntry({ edgeKey: encodeEdgeKey('a', 'c', 'links'), live: false }),
    ]);
    const snapshot = new ConeRecordSnapshot([child]);

    expect(requirePostingNode(snapshot, address, { entries: 2, live: 1 })).toBe(child);
    expect(() => requirePostingNode(snapshot, address, { entries: 1, live: 1 })).toThrow(expect.objectContaining({
      ...CORRUPT, message: 'Edge posting child counts differ from its branch',
    }));
    expect(() => requirePostingNode(snapshot, address, { entries: 2, live: 2 })).toThrow(expect.objectContaining({
      ...CORRUPT, message: 'Edge posting child counts differ from its branch',
    }));
  });

  it('refuses a posting key that names a record of another kind', () => {
    const address = EdgePostingAddress.root(OUT_A_LINKS, NARROW);
    /** A snapshot that answers every key with an edge record, as a trie with a misplaced blob would. */
    class MisplacedSnapshot extends ConeRecordSnapshot {
      override get(): ConeRecord {
        return ConeEdgeRecord.empty(encodeEdgeKey('a', 'b', 'links'));
      }
    }

    expect(() => readPostingNode(new MisplacedSnapshot([]), address)).toThrow(expect.objectContaining({
      ...CORRUPT, message: 'Edge posting key names a different kind of record',
    }));
  });

  it('stops the fold with the capacity obstruction when the store would refuse a posting record', async () => {
    class RefusesFullBucket extends InMemoryConeRecordStore {
      override recordOverBound(record: ConeRecord): ConeRecordOverBound | null {
        return record instanceof EdgePostingBucket && record.entries.length === 2
          ? new ConeRecordOverBound({ key: record.key(), encodedBytes: codec.encode(record).byteLength, reason: 'fixture posting bound' })
          : super.recordOverBound(record);
      }
    }
    const store = new RefusesFullBucket();
    const first = await foldAll(store, [entry('w1', [add('a', 'b', 'links', 'w1', 1)])], { directory: NARROW });
    const writes = store.recordWrites;
    const blocked = entry('w1', [add('a', 'c', 'links', 'w1', 2)]);

    const { root, outcomes: [outcome] } = await foldEach(store, [blocked], { root: first, directory: NARROW });

    expect(outcome).toBeInstanceOf(ConeDirectoryCapacityObstruction);
    expect(outcome).toMatchObject({ code: 'E_CONE_DIRECTORY_CAPACITY', patchSha: blocked.sha });
    expect(outcome instanceof ConeDirectoryCapacityObstruction ? outcome.describe() : '').toContain('would grow index record posting/');
    expect(root).toBe(first);
    expect(store.recordWrites).toBe(writes);
  });
});

describe('edge posting fork bound (#1437)', () => {
  it('stops the fold with the capacity obstruction when the store would refuse a fork, not a bucket', async () => {
    class RefusesFork extends InMemoryConeRecordStore {
      override recordOverBound(record: ConeRecord): ConeRecordOverBound | null {
        return record instanceof EdgePostingBranch
          ? new ConeRecordOverBound({ key: record.key(), encodedBytes: codec.encode(record).byteLength, reason: 'fixture fork bound' })
          : super.recordOverBound(record);
      }
    }
    const store = new RefusesFork();
    const first = await foldAll(store, [entry('w1', [add('a', 'b', 'links', 'w1', 1), add('a', 'c', 'links', 'w1', 2)])], { directory: NARROW });
    const writes = store.recordWrites;
    const blocked = entry('w1', [add('a', 'd', 'links', 'w1', 3)]);

    const { root, outcomes: [outcome] } = await foldEach(store, [blocked], { root: first, directory: NARROW });

    expect(postingRecords(store, first).some((record) => record instanceof EdgePostingBranch)).toBe(false);
    expect(outcome).toBeInstanceOf(ConeDirectoryCapacityObstruction);
    expect(outcome).toMatchObject({ code: 'E_CONE_DIRECTORY_CAPACITY', patchSha: blocked.sha });
    expect(root).toBe(first);
    expect(store.recordWrites).toBe(writes);
  });
});
