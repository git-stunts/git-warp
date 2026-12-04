import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import RetainedGraphError from '../../../../../src/domain/errors/RetainedGraphError.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryEntry from '../../../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryPage, { SELECTION_DIRECTORY_PAGE_SIZE } from '../../../../../src/domain/retained/SelectionDirectoryPage.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeReader from '../../../../../src/domain/services/cone/ConeReader.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionReader from '../../../../../src/domain/services/cone/ConeSelectionReader.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import { edgeAdd, foldSelection, nodeAdd, selectionEntry } from '../../../../helpers/coneSelectionFolds.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';

/*
 * A selection read refuses corrupt index contents with E_CONE_RECORD_CORRUPT
 * (#816 S2). The subject check (endpoint or label) covers every member
 * before the liveness filter (B-F-2, M-F-3, M-F-4), and an address refusal
 * keeps its cause (B-F-3).
 */

const V1 = SelectionGeometry.chunks();
const out = (nodeId: string): SelectionIndex => SelectionIndex.adjacency('out', nodeId);

/** Writes a block of `index` holding `dot` and the directory page that marks it, over `root`. */
async function forge(store: InMemoryConeRecordStore, root: ConeRoot, index: SelectionIndex, dot: Dot): Promise<ConeRoot> {
  const ordinal = GraphOrdinal.fromDot('edge', dot);
  const block = OrdinalBitmapBlock.emptyOfOrdinal(index, ordinal, V1).withOrdinal(ordinal);
  const page = new SelectionDirectoryPage({ index, set: 'edge', pageIndex: 0, entries: [new SelectionDirectoryEntry({ chunk: block.chunk, liveBlocks: 1n })] });
  return await store.writeRecords(root, [block, page]);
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

  it.each([
    { name: 'one entry on the second page', writers: SELECTION_DIRECTORY_PAGE_SIZE + 1 },
    { name: 'a full first page and an empty last page', writers: SELECTION_DIRECTORY_PAGE_SIZE },
  ])('refuses a directory that lost its page after a full page: $name (M-F-5)', async ({ writers }) => {
    const store = new InMemoryConeRecordStore();
    const ids = Array.from({ length: writers }, (_unused, position) => `w${String(position).padStart(4, '0')}`);
    const root = await foldSelection(store, [
      selectionEntry('s', [nodeAdd('a', 's', 1)]),
      ...ids.map((writer, position) => selectionEntry(writer, [nodeAdd(`n${String(position)}`, writer, 1), edgeAdd('a', `n${String(position)}`, 'k', new Dot(writer, 2))])),
    ]);
    const intact = await new ConeSelectionReader(store).liveEdges(root, out('a'));
    expect(intact.edgeKeys).toHaveLength(writers);
    const lost = ConeRecordKey.forSelectionDirectoryPage({ index: out('a'), set: 'edge', pageIndex: 1 }).toString();
    const kept = store.allRecords(root).filter((record) => record.key().toString() !== lost);
    expect(kept).toHaveLength(store.allRecords(root).length - 1);
    const damaged = new InMemoryConeRecordStore();
    const damagedRoot = await damaged.writeRecords(ConeRoot.empty(), kept);
    await expect(new ConeSelectionReader(damaged).liveEdges(damagedRoot, out('a'))).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT', message: 'Selection directory ends on a full page, so its next page is lost',
    });
  }, 120_000);
});
