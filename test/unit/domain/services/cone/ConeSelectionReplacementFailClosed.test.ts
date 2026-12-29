import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionDirectory from '../../../../../src/domain/services/cone/ConeSelectionDirectory.ts';
import ConeSelectionReader from '../../../../../src/domain/services/cone/ConeSelectionReader.ts';
import { encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import { edgeAdd, foldSelection, indexMembers, nodeAdd, selectionEntry } from '../../../../helpers/coneSelectionFolds.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';

/*
 * A fold that replaces a representative refuses a store that lost the
 * records it reads to find the dot's other holders (#816 S2, BP-F-1). A
 * missing dot page or edge record must not read as empty, because then the
 * fold drops a still-live edge from the index without a refusal.
 */

const X = 'w_x';
const Y = 'w_y';
const AB = encodeEdgeKey('a', 'b', 'l');
const AC = encodeEdgeKey('a', 'c', 'l');

/** Edges a->b and a->c that share the dot `shared` of Y (#1022), with one record dropped from the store. */
async function damagedStore(shared: Dot, lostKey: ConeRecordKey): Promise<{ store: InMemoryConeRecordStore; root: ConeRoot }> {
  const store = new InMemoryConeRecordStore();
  const root = await foldSelection(store, [
    selectionEntry(X, [nodeAdd('a', X, 1), nodeAdd('b', X, 2), nodeAdd('c', X, 3)]),
    selectionEntry(X, [edgeAdd('a', 'b', 'l', shared), edgeAdd('a', 'c', 'l', shared)]),
  ]);
  const lost = lostKey.toString();
  const kept = store.allRecords(root).filter((record) => record.key().toString() !== lost);
  expect(kept).toHaveLength(store.allRecords(root).length - 1);
  const damaged = new InMemoryConeRecordStore();
  return { store: damaged, root: await damaged.writeRecords(ConeRoot.empty(), kept) };
}

/** Folds Y's smaller add-dot of a->b, which replaces the shared dot as a->b's representative. */
async function foldReplacement(store: InMemoryConeRecordStore, root: ConeRoot, smaller: Dot): Promise<void> {
  const session = new ConeFoldSession({ store, root });
  await ConeFold.fold(session, selectionEntry(Y, [edgeAdd('a', 'b', 'l', smaller)]));
  await session.commit();
}

describe('fail-closed replacement folds (#816 S2, BP-F-1)', () => {
  it('refuses a replacement whose other holder lost its edge record', async () => {
    const { store, root } = await damagedStore(new Dot(Y, 10), ConeRecordKey.forEdge(AC));
    await expect(foldReplacement(store, root, new Dot(Y, 5))).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT',
      message: 'Selection fold replaces a representative whose other holder has no edge record',
      context: { edgeKey: AB, dot: 'w_y:10', owner: AC },
    });
  });

  it('refuses a replacement whose dot page is lost, when the fold does not change that page', async () => {
    const { store, root } = await damagedStore(new Dot(Y, 300), ConeRecordKey.forDotPage('edge', Y, 1));
    await expect(foldReplacement(store, root, new Dot(Y, 5))).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT',
      message: 'Selection fold replaces a representative that its dot page does not claim for the edge',
      context: { edgeKey: AB, dot: 'w_y:300' },
    });
  });

  it('refuses a replacement whose dot page is lost, when the fold changes that page', async () => {
    const { store, root } = await damagedStore(new Dot(Y, 10), ConeRecordKey.forDotPage('edge', Y, 0));
    await expect(foldReplacement(store, root, new Dot(Y, 5))).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT',
      message: 'Selection fold replaces a representative that its dot page does not claim for the edge',
      context: { edgeKey: AB, dot: 'w_y:10' },
    });
  });
});

/*
 * A replaced representative was a member of its block, so that block has a
 * record. A fold refuses a store that lost it, also when the whole directory
 * of the index is lost with it (#1317, BP-F-2). The directory alone cannot
 * refuse then: without an entry it reads the lost block as a chunk's first.
 */

const LARGER = new Dot(Y, 10);
const SMALLER = new Dot(Y, 5);
const CD = encodeEdgeKey('c', 'd', 'm');
const REPLACED_IN = [SelectionIndex.adjacency('out', 'a'), SelectionIndex.adjacency('in', 'b'), SelectionIndex.label('l')];
const FIRST_WRITTEN = [SelectionIndex.adjacency('out', 'c'), SelectionIndex.adjacency('in', 'd'), SelectionIndex.label('m')];

/** The edge a->b with Y's larger dot as its representative, carried by a patch of X (exception 2). */
async function representedEdge(): Promise<{ store: InMemoryConeRecordStore; root: ConeRoot }> {
  const store = new InMemoryConeRecordStore();
  const root = await foldSelection(store, [
    selectionEntry(X, [nodeAdd('a', X, 1), nodeAdd('b', X, 2), nodeAdd('c', X, 3), nodeAdd('d', X, 4), edgeAdd('a', 'b', 'l', LARGER)]),
  ]);
  return { store, root };
}

/** The chunks `index` lists under `root`, each with its live blocks. */
async function listedChunks(store: InMemoryConeRecordStore, root: ConeRoot, index: SelectionIndex): Promise<string[]> {
  const directory = await ConeSelectionDirectory.read((keys) => store.readRecords(root, keys), { index, set: 'edge' });
  return directory.entries.map((entry) => `${entry.chunk.toString()}:${entry.blocks().join(',')}`);
}

/** A copy of the store without the block of `index` that holds `member` and without the two roots of that index's directory. */
async function withoutBlockAndDirectory(
  intact: { store: InMemoryConeRecordStore; root: ConeRoot }, index: SelectionIndex, member: Dot,
): Promise<{ store: InMemoryConeRecordStore; root: ConeRoot }> {
  const { store, root } = intact;
  const block = OrdinalBitmapBlock.emptyOfOrdinal(index, GraphOrdinal.fromDot('edge', member), SelectionGeometry.chunks());
  const directory = await ConeSelectionDirectory.read((keys) => store.readRecords(root, keys), { index, set: 'edge' });
  const lost = new Set([block.key(), ...directory.keys].map((key) => key.toString()));
  const kept = store.allRecords(root).filter((record) => !lost.has(record.key().toString()));
  expect(kept).toHaveLength(store.allRecords(root).length - 3);
  const damaged = new InMemoryConeRecordStore();
  return { store: damaged, root: await damaged.writeRecords(ConeRoot.empty(), kept) };
}

describe('fail-closed replacement folds over a lost block (#1317, BP-F-2)', () => {
  it.each(REPLACED_IN.map((index) => [index.toString(), index] as const))(
    'refuses a replacement in %s when its block record and its directory are both lost',
    async (name, index) => {
      const { store, root } = await withoutBlockAndDirectory(await representedEdge(), index, LARGER);
      expect(await listedChunks(store, root, index)).toEqual([]);
      await expect(foldReplacement(store, root, SMALLER)).rejects.toMatchObject({
        code: 'E_CONE_RECORD_CORRUPT',
        message: 'Selection fold replaces a representative whose block has no record',
        context: { index: name, chunk: 'edge/w_y/0/0', block: 0 },
      });
    },
  );

  it('still gives a new subject its first block and its directory, in the fold that replaces a representative', async () => {
    const { store, root } = await representedEdge();
    for (const index of FIRST_WRITTEN) {
      expect(await listedChunks(store, root, index), index.toString()).toEqual([]);
    }
    const after = await foldSelection(store, [selectionEntry(Y, [edgeAdd('a', 'b', 'l', SMALLER), edgeAdd('c', 'd', 'm', new Dot(Y, 6))])], root);
    for (const index of FIRST_WRITTEN) {
      expect(await listedChunks(store, after, index), index.toString()).toEqual(['edge/w_y/0/0:0']);
      expect(indexMembers(store, after, index), index.toString()).toEqual(['edge/w_y:6']);
      expect((await new ConeSelectionReader(store).liveEdges(after, index)).edgeKeys, index.toString()).toEqual([CD]);
    }
    for (const index of REPLACED_IN) {
      expect(indexMembers(store, after, index), index.toString()).toEqual(['edge/w_y:5']);
      expect((await new ConeSelectionReader(store).liveEdges(after, index)).edgeKeys, index.toString()).toEqual([AB]);
    }
  });
});
