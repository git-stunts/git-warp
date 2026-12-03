import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryEntry from '../../../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryPage, { SELECTION_DIRECTORY_PAGE_SIZE } from '../../../../../src/domain/retained/SelectionDirectoryPage.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeDotClaim from '../../../../../src/domain/services/cone/ConeDotClaim.ts';
import ConeDotPage from '../../../../../src/domain/services/cone/ConeDotPage.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import type { ConeRecord } from '../../../../../src/domain/services/cone/ConeRecord.ts';
import ConeReader from '../../../../../src/domain/services/cone/ConeReader.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionReader from '../../../../../src/domain/services/cone/ConeSelectionReader.ts';
import { encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import ConeRecordCborCodec from '../../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';

const V1 = SelectionGeometry.chunks();
let shas = 0;

function entry(writer: string, ops: PatchOp[]): PatchEntry {
  shas += 1;
  return new PatchEntry({ patch: new Patch({ writer, lamport: shas, context: {}, ops }), sha: shas.toString(16).padStart(40, '0') });
}

const node = (id: string, writer: string, counter: number): NodeAdd => new NodeAdd(id, new Dot(writer, counter));
const edge = (from: string, to: string, label: string, dot: Dot): EdgeAdd => new EdgeAdd({ from, to, label, dot });
const edgeOrdinal = (dot: Dot): GraphOrdinal => GraphOrdinal.fromDot('edge', dot);

/** Folds each entry in its own session and returns the records each one staged. */
async function foldEach(store: InMemoryConeRecordStore, entries: readonly PatchEntry[], start = ConeRoot.empty()): Promise<{ root: ConeRoot; staged: ConeRecord[][] }> {
  let root = start;
  const staged: ConeRecord[][] = [];
  const write = store.writeRecords.bind(store);
  for (const patchEntry of entries) {
    const batch: ConeRecord[] = [];
    store.writeRecords = async (at, records) => {
      batch.push(...records);
      return await write(at, records);
    };
    const session = new ConeFoldSession({ store, root });
    expect(await ConeFold.fold(session, patchEntry)).toBeInstanceOf(ConeFolded);
    root = await session.commit();
    staged.push(batch);
  }
  store.writeRecords = write;
  return { root, staged };
}

const keysOf = (records: readonly ConeRecord[]): string[] => records.map((record) => record.key().toString()).sort();
const blockKey = (index: SelectionIndex, dot: Dot): string => OrdinalBitmapBlock.emptyOfOrdinal(index, edgeOrdinal(dot), V1).key().toString();
const directoryKey = (index: SelectionIndex, pageIndex = 0): string =>
  ConeRecordKey.forSelectionDirectoryPage({ index, set: 'edge', pageIndex }).toString();
const out = (nodeId: string): SelectionIndex => SelectionIndex.adjacency('out', nodeId);
const into = (nodeId: string): SelectionIndex => SelectionIndex.adjacency('in', nodeId);

describe('adjacency and edge-label selection blocks (#816 S2)', () => {
  it('an edge add stages its out, in and label blocks, and rewrites no endpoint record', async () => {
    const store = new InMemoryConeRecordStore();
    const dot = new Dot('w1', 3);
    const { staged } = await foldEach(store, [
      entry('w1', [node('a', 'w1', 1), node('b', 'w1', 2)]),
      entry('w1', [edge('a', 'b', 'knows', dot)]),
    ]);
    const selection = (staged[1] ?? []).filter((record) => record.key().family === 'selection');
    expect(keysOf(selection)).toEqual([
      blockKey(LIVENESS_INDEX, dot), directoryKey(LIVENESS_INDEX),
      blockKey(out('a'), dot), directoryKey(out('a')),
      blockKey(into('b'), dot), directoryKey(into('b')),
      blockKey(SelectionIndex.label('knows'), dot), directoryKey(SelectionIndex.label('knows')),
    ].sort());
    expect((staged[1] ?? []).map((record) => record.key().family).sort()).toEqual(['dot', 'edge', ...selection.map(() => 'selection')]);
  });

  it('a one-property patch rewrites only its node record', async () => {
    const store = new InMemoryConeRecordStore();
    const { staged } = await foldEach(store, [
      entry('w1', [node('a', 'w1', 1), node('b', 'w1', 2), edge('a', 'b', 'knows', new Dot('w1', 3))]),
      entry('w2', [new NodePropSet('a', 'title', 'hello')]),
    ]);
    expect(keysOf(staged[1] ?? [])).toEqual([ConeRecordKey.forNode('a').toString()]);
  });

  it('reads a neighbourhood through the bitmaps: live edges only, in both directions', async () => {
    const store = new InMemoryConeRecordStore();
    const knows = new Dot('w1', 4);
    const likes = new Dot('w2', 1);
    const gone = new Dot('w1', 5);
    const { root } = await foldEach(store, [
      entry('w1', [node('a', 'w1', 1), node('b', 'w1', 2), node('c', 'w1', 3), edge('a', 'b', 'knows', knows), edge('a', 'c', 'old', gone)]),
      entry('w2', [edge('c', 'a', 'likes', likes)]),
      entry('w1', [new EdgeRemove({ from: 'a', to: 'c', label: 'old', observedDots: [Dot.encode(gone)] })]),
    ]);
    const neighbourhood = await new ConeReader(store).neighbourhoodRecords(root, 'a');
    expect(neighbourhood.edges.map((record) => record.edgeKey).sort()).toEqual([encodeEdgeKey('a', 'b', 'knows'), encodeEdgeKey('c', 'a', 'likes')].sort());
    expect(neighbourhood.neighbours.map((record) => record.nodeId).sort()).toEqual(['b', 'c']);
    const read = new Set(neighbourhood.recordKeys().map((key) => key.toString()));
    expect(read.has(blockKey(out('a'), knows))).toBe(true);
    // Liveness comes from the edge records (#1288): no liveness block is read, and the removed edge's record is read to rule it out.
    expect(read.has(blockKey(LIVENESS_INDEX, knows))).toBe(false);
    expect(read.has(ConeRecordKey.forEdge(encodeEdgeKey('a', 'c', 'old')).toString())).toBe(true);
  });

  it('a writer\'s re-add of an edge it already added stages no adjacency or label block (#1288)', async () => {
    const store = new InMemoryConeRecordStore();
    const first = new Dot('w1', 3);
    const { staged } = await foldEach(store, [
      entry('w1', [node('a', 'w1', 1), node('b', 'w1', 2), edge('a', 'b', 'knows', first)]),
      entry('w1', [edge('a', 'b', 'knows', new Dot('w1', 4))]),
      entry('w1', [new EdgeRemove({ from: 'a', to: 'b', label: 'knows', observedDots: [Dot.encode(first), 'w1:4'] })]),
      entry('w1', [edge('a', 'b', 'knows', new Dot('w1', 6))]),
    ]);
    for (const batch of staged.slice(1)) {
      const blocks = batch.filter((record) => record instanceof OrdinalBitmapBlock).map((record) => record.key().toString());
      expect(blocks).toEqual([blockKey(LIVENESS_INDEX, first)]);
    }
  });

  it('another writer\'s first add-dot of an edge joins each index once, and its later re-adds stage none (#1288)', async () => {
    const store = new InMemoryConeRecordStore();
    const second = new Dot('w2', 1);
    const { staged } = await foldEach(store, [
      entry('w1', [node('a', 'w1', 1), node('b', 'w1', 2), edge('a', 'b', 'knows', new Dot('w1', 3))]),
      entry('w2', [edge('a', 'b', 'knows', second)]),
      entry('w2', [edge('a', 'b', 'knows', new Dot('w2', 2))]),
    ]);
    const blocksOf = (batch: readonly ConeRecord[]): string[] => keysOf(batch.filter((record) => record instanceof OrdinalBitmapBlock));
    expect(blocksOf(staged[1] ?? [])).toEqual([
      blockKey(LIVENESS_INDEX, second), blockKey(out('a'), second), blockKey(into('b'), second), blockKey(SelectionIndex.label('knows'), second),
    ].sort());
    expect(blocksOf(staged[2] ?? [])).toEqual([blockKey(LIVENESS_INDEX, second)]);
  });

  it('selects an edge its writer removed and added again, though the first add-dot the indexes hold is dead (#1288)', async () => {
    const store = new InMemoryConeRecordStore();
    const first = new Dot('w1', 3);
    const { root } = await foldEach(store, [
      entry('w1', [node('a', 'w1', 1), node('b', 'w1', 2), edge('a', 'b', 'knows', first)]),
      entry('w1', [new EdgeRemove({ from: 'a', to: 'b', label: 'knows', observedDots: [Dot.encode(first)] })]),
    ]);
    const selection = new ConeSelectionReader(store);
    expect((await selection.liveEdges(root, out('a'))).edgeKeys).toEqual([]);
    const { root: readded } = await foldEach(store, [entry('w1', [edge('a', 'b', 'knows', new Dot('w1', 5))])], root);
    for (const index of [out('a'), into('b'), SelectionIndex.label('knows')]) {
      const selected = await selection.liveEdges(readded, index);
      expect(selected.edgeKeys).toEqual([encodeEdgeKey('a', 'b', 'knows')]);
      expect(selected.edges.map((record) => record.edgeKey)).toEqual([encodeEdgeKey('a', 'b', 'knows')]);
    }
  });

  it('selects the live edges of a label across writers, chunks and directory pages', async () => {
    const store = new InMemoryConeRecordStore();
    const writers = Array.from({ length: SELECTION_DIRECTORY_PAGE_SIZE + 2 }, (_unused, position) => `w${String(position).padStart(4, '0')}`);
    const far = new Dot('w0000', 2 ** 16 + 5);
    const entries = [
      entry('w0000', [node('hub', 'w0000', 1)]),
      ...writers.map((writer, position) => entry(writer, [node(`n${String(position)}`, writer, 2), edge(`n${String(position)}`, 'hub', 'tag', new Dot(writer, 3))])),
      entry('w0000', [edge('hub', 'n0', 'tag', far)]),
    ];
    const { root } = await foldEach(store, entries);
    const label = await new ConeSelectionReader(store).liveEdges(root, SelectionIndex.label('tag'));
    expect(label.edgeKeys).toHaveLength(writers.length + 1);
    expect(new Set(label.edgeKeys)).toEqual(new Set([
      ...writers.map((_writer, position) => encodeEdgeKey(`n${String(position)}`, 'hub', 'tag')), encodeEdgeKey('hub', 'n0', 'tag'),
    ]));
    const pages = label.recordKeys.filter((key) => key.family === 'selection')
      .map((key) => key.toString()).filter((key) => key === directoryKey(SelectionIndex.label('tag'), 1));
    expect(pages).toHaveLength(1);
    const incoming = await new ConeReader(store).neighbourhoodRecords(root, 'hub');
    expect(incoming.edges).toHaveLength(writers.length + 1);
    const stored = (await store.readRecords(root, [ConeRecordKey.forSelectionDirectoryPage({ index: into('hub'), set: 'edge', pageIndex: 1 })]))
      .get(ConeRecordKey.forSelectionDirectoryPage({ index: into('hub'), set: 'edge', pageIndex: 1 }));
    expect(stored).toBeInstanceOf(SelectionDirectoryPage);
  });

  it('round-trips adjacency and label blocks and directory pages through the record codec', () => {
    const codec = new ConeRecordCborCodec(new CborCodec());
    const dot = new Dot('w1', 7);
    for (const index of [out('a'), into('a'), SelectionIndex.label('knows')]) {
      const block = OrdinalBitmapBlock.emptyOfOrdinal(index, edgeOrdinal(dot), V1).withOrdinal(edgeOrdinal(dot));
      const page = new SelectionDirectoryPage({ index, set: 'edge', pageIndex: 0, entries: [new SelectionDirectoryEntry({ chunk: block.chunk, liveBlocks: 1n })] });
      const [decodedBlock, decodedPage] = [codec.decode(codec.encode(block)), codec.decode(codec.encode(page))];
      expect(decodedBlock instanceof OrdinalBitmapBlock && decodedBlock.equals(block)).toBe(true);
      expect(decodedPage instanceof SelectionDirectoryPage && decodedPage.equals(page)).toBe(true);
    }
  });

  it('fails closed when a directory marks a block that is absent or has no members', async () => {
    const store = new InMemoryConeRecordStore();
    const empty = OrdinalBitmapBlock.emptyOfOrdinal(out('a'), edgeOrdinal(new Dot('w1', 3)), V1);
    const page = new SelectionDirectoryPage({ index: out('a'), set: 'edge', pageIndex: 0, entries: [new SelectionDirectoryEntry({ chunk: empty.chunk, liveBlocks: 1n })] });
    const absent = await store.writeRecords(ConeRoot.empty(), [page]);
    await expect(new ConeSelectionReader(store).liveEdges(absent, out('a'))).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
    const hollow = await store.writeRecords(absent, [empty]);
    await expect(new ConeReader(store).neighbourhoodRecords(hollow, 'a')).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
  });

  it('fails closed when an index names an edge whose record is absent', async () => {
    // A member is an add-dot that the fold took from the edge's record, so the record exists; only a corrupt store lacks it.
    const store = new InMemoryConeRecordStore();
    const dot = new Dot('w1', 3);
    const block = OrdinalBitmapBlock.emptyOfOrdinal(out('a'), edgeOrdinal(dot), V1).withOrdinal(edgeOrdinal(dot));
    const page = new SelectionDirectoryPage({ index: out('a'), set: 'edge', pageIndex: 0, entries: [new SelectionDirectoryEntry({ chunk: block.chunk, liveBlocks: 1n })] });
    const dots = ConeDotPage.empty('edge', 'w1', 0).withClaim(3, ConeDotClaim.none().withOwner(encodeEdgeKey('a', 'b', 'x')));
    const corrupt = await store.writeRecords(ConeRoot.empty(), [block, page, dots]);
    await expect(new ConeSelectionReader(store).liveEdges(corrupt, out('a'))).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT', message: 'Selection index names an edge whose record is absent',
    });
  });

  it('fails closed when an adjacency block names an edge that is not incident to its node', async () => {
    const store = new InMemoryConeRecordStore();
    const dot = new Dot('w1', 3);
    const { root } = await foldEach(store, [entry('w1', [node('a', 'w1', 1), node('b', 'w1', 2), edge('b', 'a', 'x', dot)])]);
    const forged = OrdinalBitmapBlock.emptyOfOrdinal(out('a'), edgeOrdinal(dot), V1).withOrdinal(edgeOrdinal(dot));
    const page = new SelectionDirectoryPage({ index: out('a'), set: 'edge', pageIndex: 0, entries: [new SelectionDirectoryEntry({ chunk: forged.chunk, liveBlocks: 1n })] });
    const corrupt = await store.writeRecords(root, [forged, page]);
    await expect(new ConeReader(store).neighbourhoodRecords(corrupt, 'a')).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
  });

  it('writes the same adjacency and label bytes in every fold order', async () => {
    const patches = [
      entry('w1', [node('a', 'w1', 1), node('b', 'w1', 2), edge('a', 'b', 'x', new Dot('w1', 3))]),
      entry('w2', [edge('b', 'a', 'x', new Dot('w2', 1)), edge('a', 'b', 'x', new Dot('w2', 2))]),
      entry('w3', [new EdgeRemove({ from: 'a', to: 'b', label: 'x', observedDots: [Dot.encode(new Dot('w1', 3))] })]),
    ];
    const orders = [[0, 1, 2], [2, 1, 0], [1, 2, 0]];
    const planes: Array<Map<string, OrdinalBitmapBlock | SelectionDirectoryPage>> = [];
    for (const order of orders) {
      const store = new InMemoryConeRecordStore();
      const { root } = await foldEach(store, order.map((position) => patches[position]).filter((patch) => patch !== undefined));
      planes.push(new Map(store.allRecords(root).flatMap((record) =>
        (record instanceof OrdinalBitmapBlock || record instanceof SelectionDirectoryPage ? [[record.key().toString(), record]] : []))));
    }
    for (const plane of planes.slice(1)) {
      expect([...plane.keys()].sort()).toEqual([...(planes[0]?.keys() ?? [])].sort());
      for (const [key, record] of plane) {
        const first = planes[0]?.get(key);
        expect(first !== undefined && (first instanceof OrdinalBitmapBlock ? record instanceof OrdinalBitmapBlock && first.equals(record)
          : record instanceof SelectionDirectoryPage && first.equals(record)), key).toBe(true);
      }
    }
  });
});
