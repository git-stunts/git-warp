import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import RetainedGraphError from '../../../../../src/domain/errors/RetainedGraphError.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryEntry from '../../../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLeaf from '../../../../../src/domain/retained/SelectionDirectoryLeaf.ts';
import SelectionDirectoryRoot from '../../../../../src/domain/retained/SelectionDirectoryRoot.ts';
import SelectionLeafBoundary from '../../../../../src/domain/retained/SelectionLeafBoundary.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeReader from '../../../../../src/domain/services/cone/ConeReader.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionReader from '../../../../../src/domain/services/cone/ConeSelectionReader.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import { edgeAdd, foldSelection, nodeAdd, selectionEntry } from '../../../../helpers/coneSelectionFolds.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import { leafChunks } from '../../../../helpers/selectionLeafChunks.ts';

/*
 * A selection read refuses corrupt index contents with E_CONE_RECORD_CORRUPT
 * (#816 S2). The subject check (endpoint or label) covers every member
 * before the liveness filter (B-F-2, M-F-3, M-F-4), and an address refusal
 * keeps its cause (B-F-3).
 */

const V1 = SelectionGeometry.chunks();
const out = (nodeId: string): SelectionIndex => SelectionIndex.adjacency('out', nodeId);

/** Writes a block of `index` holding `dot` and the directory records that mark it, over `root`: a tail, or a root, a leaf and an empty tail. */
async function forge(store: InMemoryConeRecordStore, root: ConeRoot, index: SelectionIndex, dot: Dot): Promise<ConeRoot> {
  const ordinal = GraphOrdinal.fromDot('edge', dot);
  const block = OrdinalBitmapBlock.emptyOfOrdinal(index, ordinal, V1).withOrdinal(ordinal);
  const { chunk } = block;
  const entries = [new SelectionDirectoryEntry({ chunk, liveBlocks: 1n })];
  const directory = SelectionLeafBoundary.ends(chunk)
    ? [
      new SelectionDirectoryRoot({ index, set: 'edge', ends: [chunk] }),
      new SelectionDirectoryLeaf({ index, set: 'edge', end: chunk, rooted: true, entries }),
      new SelectionDirectoryLeaf({ index, set: 'edge', end: null, rooted: true, entries: [] }),
    ]
    : [new SelectionDirectoryLeaf({ index, set: 'edge', end: null, rooted: false, entries })];
  return await store.writeRecords(root, [block, ...directory]);
}

describe('fail-closed selection reads (#816 S2)', () => {
  it('refuses a label block that names a live edge of another label (M-F-3)', async () => {
    const store = new InMemoryConeRecordStore();
    const dot = new Dot('w', 3);
    const root = await foldSelection(store, [selectionEntry('w', [nodeAdd('a', 'w', 1), nodeAdd('b', 'w', 2), edgeAdd('a', 'b', 'z', dot)])]);
    const corrupt = await forge(store, root, SelectionIndex.label('k'), dot);
    await expect(new ConeSelectionReader(store).liveEdges(corrupt, SelectionIndex.label('k'))).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT', message: 'Selection index names a member whose edges its subject does not select',
    });
  });

  it('refuses an adjacency block that names a dead edge that is not incident, before the liveness filter (B-F-2, M-F-4)', async () => {
    const store = new InMemoryConeRecordStore();
    const dot = new Dot('w', 3);
    const root = await foldSelection(store, [
      selectionEntry('w', [nodeAdd('a', 'w', 1), nodeAdd('b', 'w', 2), edgeAdd('b', 'a', 'x', dot)]),
      selectionEntry('w', [new EdgeRemove({ from: 'b', to: 'a', label: 'x', observedDots: [Dot.encode(dot)] })]),
    ]);
    const corrupt = await forge(store, root, out('a'), dot);
    await expect(new ConeReader(store).neighbourhoodRecords(corrupt, 'a')).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT', message: 'Selection index names a member whose edges its subject does not select',
    });
  });

  it('refuses a member that no add tagged as corrupt, and keeps the address refusal as its cause (B-F-3)', async () => {
    const store = new InMemoryConeRecordStore();
    const root = await foldSelection(store, [selectionEntry('w', [nodeAdd('a', 'w', 1)])]);
    const corrupt = await forge(store, root, out('a'), new Dot('w', 9));
    const refusal = await new ConeSelectionReader(store).liveEdges(corrupt, out('a')).then(() => null, (error: Error) => error);
    expect(refusal).toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', context: { index: 'out/a', ordinal: 'edge/w:9', cause: 'E_RETAINED_ADDRESS_MISSING' } });
    expect(refusal?.cause).toBeInstanceOf(RetainedGraphError);
    expect(refusal?.cause).toMatchObject({ code: 'E_RETAINED_ADDRESS_MISSING' });
  });

  describe('a directory that lost a record (#1292)', () => {
    const [low, high] = leafChunks(2, 'boundary', 'edge');
    const interior = leafChunks(3, 'interior', 'edge');
    const writers = [low, high, ...interior].map((chunk) => chunk?.segment.writerId ?? '');
    const directory: { readonly index: SelectionIndex; readonly set: 'edge' } = { index: out('a'), set: 'edge' };

    /** `out/a` holding one edge of each writer: two leaves that end on a boundary, and a tail. */
    async function boundedDirectory(store: InMemoryConeRecordStore): Promise<ConeRoot> {
      return await foldSelection(store, [
        selectionEntry('s', [nodeAdd('a', 's', 1)]),
        ...writers.map((writer, position) => selectionEntry(writer, [
          nodeAdd(`n${String(position)}`, writer, 1), edgeAdd('a', `n${String(position)}`, 'k', new Dot(writer, 2)),
        ])),
      ]);
    }

    /** The records under `root` without the record at `lost`, in a fresh store. */
    async function without(store: InMemoryConeRecordStore, root: ConeRoot, lost: ConeRecordKey): Promise<{ damaged: InMemoryConeRecordStore; root: ConeRoot }> {
      const kept = store.allRecords(root).filter((record) => !record.key().equals(lost));
      expect(kept).toHaveLength(store.allRecords(root).length - 1);
      const damaged = new InMemoryConeRecordStore();
      return { damaged, root: await damaged.writeRecords(ConeRoot.empty(), kept) };
    }

    it.each([
      { name: 'its root', lost: () => ConeRecordKey.forSelectionDirectoryRoot(directory), message: 'Selection directory tail names a root that is absent' },
      { name: 'its tail', lost: () => ConeRecordKey.forSelectionDirectoryLeaf({ ...directory, end: null }), message: 'Selection directory root has no tail that names it' },
      {
        name: 'a leaf its root lists', lost: () => ConeRecordKey.forSelectionDirectoryLeaf({ ...directory, end: high ?? null }),
        message: 'Selection directory root lists a leaf whose record is absent',
      },
    ])('refuses to read or fold a directory that lost $name', async ({ lost, message }) => {
      const store = new InMemoryConeRecordStore();
      const root = await boundedDirectory(store);
      expect((await new ConeSelectionReader(store).liveEdges(root, out('a'))).edgeKeys).toHaveLength(writers.length);
      const { damaged, root: damagedRoot } = await without(store, root, lost());
      await expect(new ConeSelectionReader(damaged).liveEdges(damagedRoot, out('a'))).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message });
      // A fold whose change lands in the leaf that `high` ends meets the same refusal.
      const writer = high?.segment.writerId ?? '';
      const late = selectionEntry(writer, [edgeAdd('a', 'n-late', 'k', new Dot(writer, 1_025))]);
      await expect(foldSelection(damaged, [late], damagedRoot)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message });
    }, 60_000);

    it('refuses a tail that lists an entry of a leaf before it', async () => {
      const store = new InMemoryConeRecordStore();
      const root = await boundedDirectory(store);
      const stolen = interior.filter((chunk) => high !== undefined && chunk.compare(high) < 0);
      expect(stolen.length).toBeGreaterThan(0);
      const entries = stolen.map((chunk) => new SelectionDirectoryEntry({ chunk, liveBlocks: 1n }));
      const forged = await store.writeRecords(root, [new SelectionDirectoryLeaf({ ...directory, end: null, rooted: true, entries })]);
      await expect(new ConeSelectionReader(store).liveEdges(forged, out('a'))).rejects.toMatchObject({
        code: 'E_CONE_RECORD_CORRUPT', message: 'Selection directory leaf lists an entry of another leaf',
      });
    });
  });
});
