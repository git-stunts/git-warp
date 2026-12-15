import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import RetainedGraphError from '../../../../../src/domain/errors/RetainedGraphError.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryAddress from '../../../../../src/domain/retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBranch from '../../../../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../../../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryLayout from '../../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import SelectionDirectoryEntry from '../../../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeReader from '../../../../../src/domain/services/cone/ConeReader.ts';
import type ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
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

/** Installs a block and the two directory roots that advertise its entry. */
async function forge(store: InMemoryConeRecordStore, root: ConeRoot, index: SelectionIndex, dot: Dot): Promise<ConeRoot> {
  const ordinal = GraphOrdinal.fromDot('edge', dot);
  const block = OrdinalBitmapBlock.emptyOfOrdinal(index, ordinal, V1).withOrdinal(ordinal);
  const { chunk } = block;
  const hash = SelectionDirectoryAddress.root({ index, set: 'edge' }, SelectionDirectoryLayout.CURRENT, 'hash');
  const ordered = SelectionDirectoryAddress.root({ index, set: 'edge' }, SelectionDirectoryLayout.CURRENT, 'ordinal');
  return await store.writeRecords(root, [
    block,
    new SelectionDirectoryBucket(hash, [new SelectionDirectoryEntry({ chunk, liveBlocks: 1n })]),
    new SelectionDirectoryBucket(ordered, [new SelectionDirectoryEntry({ chunk, liveBlocks: 0n })]),
  ]);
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

  describe('a directory that lost a record (#1347)', () => {
    const writers = Array.from({ length: 34 }, (_unused, index) => `w${String(index).padStart(2, '0')}`);
    const hash = SelectionDirectoryAddress.root({ index: out('a'), set: 'edge' }, SelectionDirectoryLayout.CURRENT, 'hash');
    const ordered = SelectionDirectoryAddress.root({ index: out('a'), set: 'edge' }, SelectionDirectoryLayout.CURRENT, 'ordinal');

    async function boundedDirectory(store: InMemoryConeRecordStore): Promise<ConeRoot> {
      return await foldSelection(store, [
        selectionEntry('s', [nodeAdd('a', 's', 1)]),
        ...writers.map((writer, position) => selectionEntry(writer, [
          nodeAdd(`n${String(position)}`, writer, 1), edgeAdd('a', `n${String(position)}`, 'k', new Dot(writer, 2)),
        ])),
      ]);
    }

    async function without(store: InMemoryConeRecordStore, root: ConeRoot, lost: ConeRecordKey): Promise<{ damaged: InMemoryConeRecordStore; root: ConeRoot }> {
      const kept = store.allRecords(root).filter((record) => !record.key().equals(lost));
      expect(kept).toHaveLength(store.allRecords(root).length - 1);
      const damaged = new InMemoryConeRecordStore();
      return { damaged, root: await damaged.writeRecords(ConeRoot.empty(), kept) };
    }

    it.each(['hash', 'ordered'])('refuses to read or fold after losing the %s root', async (view) => {
      const store = new InMemoryConeRecordStore();
      const root = await boundedDirectory(store);
      const { damaged, root: damagedRoot } = await without(store, root, (view === 'hash' ? hash : ordered).key());
      await expect(new ConeSelectionReader(damaged).liveEdges(damagedRoot, out('a')))
        .rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: 'Selection directory is missing one of its roots' });
      const late = selectionEntry('w00', [edgeAdd('a', 'n-late', 'k', new Dot('w00', 1_025))]);
      await expect(foldSelection(damaged, [late], damagedRoot))
        .rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message: 'Selection directory is missing one of its roots' });
    });

    it('refuses to read or fold through a branch that lost the touched child', async () => {
      const store = new InMemoryConeRecordStore();
      const root = await boundedDirectory(store);
      expect((await new ConeSelectionReader(store).liveEdges(root, out('a'))).edgeKeys).toHaveLength(writers.length);
      const stored = await store.readRecords(root, [hash.key()]);
      const branch = stored.get(hash.key());
      if (!(branch instanceof SelectionDirectoryBranch)) {
        throw new Error('the fixture must span more than one bucket');
      }
      const children = branch.children().map((child) => child.key());
      const childRecords = await store.readRecords(root, children);
      const bucket = childRecords.records().find((record) => record instanceof SelectionDirectoryBucket);
      const writer = bucket instanceof SelectionDirectoryBucket ? bucket.entries[0]?.chunk.segment.writerId : undefined;
      if (bucket === undefined || writer === undefined) {
        throw new Error('the fixture must have a direct child bucket to remove');
      }
      const { damaged, root: damagedRoot } = await without(store, root, bucket.key());
      const refusal = { code: 'E_CONE_RECORD_CORRUPT', message: 'Selection directory branch names a child whose record is absent' };
      await expect(new ConeSelectionReader(damaged).liveEdges(damagedRoot, out('a'))).rejects.toMatchObject(refusal);
      const late = selectionEntry(writer, [edgeAdd('a', 'n-late', 'k', new Dot(writer, 1_025))]);
      await expect(foldSelection(damaged, [late], damagedRoot)).rejects.toMatchObject(refusal);
    });

    it('refuses paired root buckets with different chunks, mixed bucket/branch roots, and undersized root branches', async () => {
      const store = new InMemoryConeRecordStore();
      const first = await foldSelection(store, [
        selectionEntry('w00', [nodeAdd('a', 'w00', 1), nodeAdd('b', 'w00', 2), edgeAdd('a', 'b', 'k', new Dot('w00', 3))]),
      ]);
      const secondStore = new InMemoryConeRecordStore();
      const second = await foldSelection(secondStore, [
        selectionEntry('w01', [nodeAdd('a', 'w01', 1), nodeAdd('c', 'w01', 2), edgeAdd('a', 'c', 'k', new Dot('w01', 3))]),
      ]);
      const firstOrd = (await store.readRecords(first, [ordered.key()])).get(ordered.key());
      const secondHash = (await secondStore.readRecords(second, [hash.key()])).get(hash.key());
      if (!(firstOrd instanceof SelectionDirectoryBucket) || !(secondHash instanceof SelectionDirectoryBucket)) {
        throw new Error('expected single-chunk root buckets');
      }
      const mismatched = new InMemoryConeRecordStore();
      const mismatchedRoot = await mismatched.writeRecords(ConeRoot.empty(), [
        ...store.allRecords(first).filter((record) => !record.key().equals(hash.key())),
        secondHash,
      ]);
      const refusal = { code: 'E_CONE_RECORD_CORRUPT', message: 'Selection directory root buckets disagree on chunks' };
      await expect(new ConeSelectionReader(mismatched).liveEdges(mismatchedRoot, out('a'))).rejects.toMatchObject(refusal);
      const late = selectionEntry('w02', [nodeAdd('d', 'w02', 1), edgeAdd('a', 'd', 'k', new Dot('w02', 2))]);
      await expect(foldSelection(mismatched, [late], mismatchedRoot)).rejects.toMatchObject(refusal);

      const twoStore = new InMemoryConeRecordStore();
      const twoRoot = await foldSelection(twoStore, [
        selectionEntry('w00', [nodeAdd('a', 'w00', 1), nodeAdd('b', 'w00', 2), edgeAdd('a', 'b', 'k', new Dot('w00', 3))]),
        selectionEntry('w01', [nodeAdd('c', 'w01', 1), edgeAdd('a', 'c', 'k', new Dot('w01', 2))]),
      ]);
      const shapeRefusal = { code: 'E_CONE_RECORD_CORRUPT', message: 'Selection directory roots have inconsistent shape' };
      const hashBranch = new SelectionDirectoryBranch(hash, '', [1, 1, 0, 0]);
      const ordBranch = new SelectionDirectoryBranch(ordered, '', [1, 1, 0, 0]);
      // 1. hash=Bucket, ordered=Branch (equal count 2) -> refused.
      const mixedOrd = new InMemoryConeRecordStore();
      const mixedOrdRoot = await mixedOrd.writeRecords(ConeRoot.empty(), [
        ...twoStore.allRecords(twoRoot).filter((record) => !record.key().equals(ordered.key())),
        ordBranch,
      ]);
      await expect(new ConeSelectionReader(mixedOrd).liveEdges(mixedOrdRoot, out('a'))).rejects.toMatchObject(shapeRefusal);
      // 2. hash=Branch, ordered=Bucket (equal count 2) -> refused.
      const mixedHash = new InMemoryConeRecordStore();
      const mixedHashRoot = await mixedHash.writeRecords(ConeRoot.empty(), [
        ...twoStore.allRecords(twoRoot).filter((record) => !record.key().equals(hash.key())),
        hashBranch,
      ]);
      await expect(new ConeSelectionReader(mixedHash).liveEdges(mixedHashRoot, out('a'))).rejects.toMatchObject(shapeRefusal);
      // 3. hash=Branch, ordered=Branch with chunkCount <= capacity (2 <= 32) -> refused.
      const undersized = new InMemoryConeRecordStore();
      const undersizedRoot = await undersized.writeRecords(ConeRoot.empty(), [
        ...twoStore.allRecords(twoRoot).filter((record) => !record.key().equals(hash.key()) && !record.key().equals(ordered.key())),
        hashBranch, ordBranch,
      ]);
      await expect(new ConeSelectionReader(undersized).liveEdges(undersizedRoot, out('a'))).rejects.toMatchObject(shapeRefusal);
    });
  });
});
