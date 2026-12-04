import { describe, expect, it } from 'vitest';
import type PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionReader from '../../../../../src/domain/services/cone/ConeSelectionReader.ts';
import { encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import {
  edgeAdd, foldSelection, indexMembers, nodeAdd, planeDifferences, selectionEntry, selectionPlane,
} from '../../../../helpers/coneSelectionFolds.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';

/*
 * The members of an adjacency or label block are a function of the edge
 * records: the least add-dot of each writer of each edge the index subject
 * selects (#816 S2, #1288, H-F-1 and M-F-1). Exception 2 of the retained
 * manifests topic lets a patch of writer X carry a dot of writer Y, so Y's
 * least add-dot can arrive after a larger one; the smaller dot then
 * replaces the larger one, and every fold order writes the same blocks.
 */

const X = 'w_x';
const Y = 'w_y';
const out = (nodeId: string): SelectionIndex => SelectionIndex.adjacency('out', nodeId);
const into = (nodeId: string): SelectionIndex => SelectionIndex.adjacency('in', nodeId);

/** The orders of `patches` to fold: each permutation the test names by position. */
function ordersOf(patches: readonly PatchEntry[], orders: ReadonlyArray<readonly number[]>): PatchEntry[][] {
  return orders.map((order) => order.flatMap((position) => patches.slice(position, position + 1)));
}

async function foldInOrder(order: readonly PatchEntry[]): Promise<{ store: InMemoryConeRecordStore; root: ConeRoot }> {
  const store = new InMemoryConeRecordStore();
  return { store, root: await foldSelection(store, order) };
}

describe('adjacency and label members are the least add-dot per writer (H-F-1, M-F-1)', () => {
  it('a foreign larger dot and the writer\'s own smaller dot write the same bytes in both fold orders', async () => {
    const patches = [
      selectionEntry(X, [nodeAdd('a', X, 1), nodeAdd('b', X, 2), edgeAdd('a', 'b', 'l', new Dot(Y, 10))]),
      selectionEntry(Y, [edgeAdd('a', 'b', 'l', new Dot(Y, 5))]),
    ];
    const folds = await Promise.all(ordersOf(patches, [[0, 1], [1, 0]]).map(foldInOrder));
    const planes = folds.map(({ store, root }) => selectionPlane(store, root));
    expect(planeDifferences(planes[0] ?? new Map(), planes[1] ?? new Map())).toEqual([]);
    for (const { store, root } of folds) {
      for (const index of [out('a'), into('b'), SelectionIndex.label('l')]) {
        expect(indexMembers(store, root, index), index.toString()).toEqual([`edge/${Y}:5`]);
        expect((await new ConeSelectionReader(store).liveEdges(root, index)).edgeKeys).toEqual([encodeEdgeKey('a', 'b', 'l')]);
      }
    }
  });

  it('writes the same bytes in every order of a foreign dot interleaved with the writer\'s own chain', async () => {
    const patches = [
      selectionEntry(Y, [nodeAdd('a', Y, 1), nodeAdd('b', Y, 2)]),
      selectionEntry(Y, [edgeAdd('a', 'b', 'k', new Dot(Y, 7))]),
      selectionEntry(X, [edgeAdd('a', 'b', 'k', new Dot(Y, 3))]),
    ];
    const folds = await Promise.all(ordersOf(patches, [[0, 1, 2], [2, 0, 1], [0, 2, 1]]).map(foldInOrder));
    const planes = folds.map(({ store, root }) => selectionPlane(store, root));
    for (const plane of planes.slice(1)) {
      expect(planeDifferences(planes[0] ?? new Map(), plane)).toEqual([]);
    }
    expect(folds.map(({ store, root }) => indexMembers(store, root, out('a')))).toEqual(folds.map(() => [`edge/${Y}:3`]));
  });

  it('keeps a replaced dot in each index where another edge that dot tagged still has it as a representative', async () => {
    const patches = [
      selectionEntry(X, [nodeAdd('a', X, 1), nodeAdd('b', X, 2), nodeAdd('c', X, 3)]),
      // A legacy patch tags two edges with one foreign dot (#1022, exception 2).
      selectionEntry(X, [edgeAdd('a', 'b', 'l', new Dot(Y, 10)), edgeAdd('a', 'c', 'l', new Dot(Y, 10))]),
      selectionEntry(Y, [edgeAdd('a', 'b', 'l', new Dot(Y, 5))]),
    ];
    const folds = await Promise.all(ordersOf(patches, [[0, 1, 2], [0, 2, 1]]).map(foldInOrder));
    const planes = folds.map(({ store, root }) => selectionPlane(store, root));
    expect(planeDifferences(planes[0] ?? new Map(), planes[1] ?? new Map())).toEqual([]);
    for (const { store, root } of folds) {
      expect(indexMembers(store, root, out('a'))).toEqual([`edge/${Y}:10`, `edge/${Y}:5`]);
      expect(indexMembers(store, root, SelectionIndex.label('l'))).toEqual([`edge/${Y}:10`, `edge/${Y}:5`]);
      expect(indexMembers(store, root, into('b'))).toEqual([`edge/${Y}:5`]);
      expect(indexMembers(store, root, into('c'))).toEqual([`edge/${Y}:10`]);
    }
  });

  it('drops a shared dot from every index when one patch replaces it on each edge it tagged', async () => {
    const patches = [
      selectionEntry(X, [nodeAdd('a', X, 1), nodeAdd('b', X, 2), nodeAdd('c', X, 3)]),
      selectionEntry(X, [edgeAdd('a', 'b', 'l', new Dot(Y, 10)), edgeAdd('a', 'c', 'l', new Dot(Y, 10))]),
      selectionEntry(Y, [edgeAdd('a', 'b', 'l', new Dot(Y, 5)), edgeAdd('a', 'c', 'l', new Dot(Y, 6))]),
    ];
    const folds = await Promise.all(ordersOf(patches, [[0, 1, 2], [0, 2, 1]]).map(foldInOrder));
    const planes = folds.map(({ store, root }) => selectionPlane(store, root));
    expect(planeDifferences(planes[0] ?? new Map(), planes[1] ?? new Map())).toEqual([]);
    for (const { store, root } of folds) {
      expect(indexMembers(store, root, out('a'))).toEqual([`edge/${Y}:5`, `edge/${Y}:6`]);
      expect(indexMembers(store, root, into('b'))).toEqual([`edge/${Y}:5`]);
      expect(indexMembers(store, root, into('c'))).toEqual([`edge/${Y}:6`]);
    }
  });

  it('refuses to replace a representative whose block record the store lost', async () => {
    const store = new InMemoryConeRecordStore();
    const root = await foldSelection(store, [selectionEntry(X, [nodeAdd('a', X, 1), nodeAdd('b', X, 2), edgeAdd('a', 'b', 'l', new Dot(Y, 10))])]);
    const lost = OrdinalBitmapBlock.emptyOfOrdinal(out('a'), GraphOrdinal.fromDot('edge', new Dot(Y, 10)), SelectionGeometry.chunks()).key().toString();
    const damaged = new InMemoryConeRecordStore();
    const start = await damaged.writeRecords(ConeRoot.empty(), store.allRecords(root).filter((record) => record.key().toString() !== lost));
    const session = new ConeFoldSession({ store: damaged, root: start });
    await expect(ConeFold.fold(session, selectionEntry(Y, [edgeAdd('a', 'b', 'l', new Dot(Y, 5))]))).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
  });

  it('a counter reset in one chain replaces the larger representative with the smaller one (M-F-2, exception 1)', async () => {
    const store = new InMemoryConeRecordStore();
    const root = await foldSelection(store, [
      selectionEntry('w', [nodeAdd('a', 'w', 1), nodeAdd('b', 'w', 2)]),
      selectionEntry('w', [edgeAdd('a', 'b', 'k', new Dot('w', 5))]),
      selectionEntry('w', [new EdgeRemove({ from: 'a', to: 'b', label: 'k', observedDots: [Dot.encode(new Dot('w', 5))] })]),
      selectionEntry('w', [edgeAdd('a', 'b', 'k', new Dot('w', 3))]),
    ]);
    expect(indexMembers(store, root, out('a'))).toEqual(['edge/w:3']);
    expect((await new ConeSelectionReader(store).liveEdges(root, out('a'))).edgeKeys).toEqual([encodeEdgeKey('a', 'b', 'k')]);
  });

  it('a replacement that empties a block in another block holds the same members and reads the same edges in both orders', async () => {
    const patches = [
      selectionEntry(X, [nodeAdd('a', X, 1), nodeAdd('b', X, 2), edgeAdd('a', 'b', 'l', new Dot(Y, 2_000))]),
      selectionEntry(Y, [edgeAdd('a', 'b', 'l', new Dot(Y, 5))]),
    ];
    const folds = await Promise.all(ordersOf(patches, [[0, 1], [1, 0]]).map(foldInOrder));
    for (const { store, root } of folds) {
      expect(indexMembers(store, root, out('a'))).toEqual([`edge/${Y}:5`]);
      expect((await new ConeSelectionReader(store).liveEdges(root, out('a'))).edgeKeys).toEqual([encodeEdgeKey('a', 'b', 'l')]);
    }
  });
});
