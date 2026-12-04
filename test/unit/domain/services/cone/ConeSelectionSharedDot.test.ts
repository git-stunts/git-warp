import { describe, expect, it } from 'vitest';
import type PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeReader from '../../../../../src/domain/services/cone/ConeReader.ts';
import ConeSelectionReader from '../../../../../src/domain/services/cone/ConeSelectionReader.ts';
import { reducePatches } from '../../../../../src/domain/services/JoinReducer.ts';
import { decodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import { edgeAdd, foldSelection, nodeAdd, selectionEntry } from '../../../../helpers/coneSelectionFolds.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';

/*
 * Legacy history can carry one add-dot on two edges (#1022). The cone fold
 * accepts such a dot while no remove names it, so the dot is a
 * representative of both edges. A selection read resolves the dot to every
 * edge it tagged and keeps the edges the index subject makes incident
 * (B-F-1, ruling option b). The oracle is a full reduction of the same
 * patches.
 */

const shared = new Dot('w1', 4);

// The blind probe (both edges leave `a`), and a shape where only one owner leaves each source node.
const HISTORIES: ReadonlyArray<readonly [string, readonly [string, string, string], readonly [string, string, string]]> = [
  ['same source', ['a', 'b', 'x'], ['a', 'c', 'y']],
  ['same target', ['a', 'b', 'x'], ['c', 'b', 'y']],
];

function sharedDotHistory(first: readonly [string, string, string], second: readonly [string, string, string]): PatchEntry[] {
  return [
    selectionEntry('w1', [nodeAdd('a', 'w1', 1), nodeAdd('b', 'w1', 2), nodeAdd('c', 'w1', 3)]),
    selectionEntry('w1', [edgeAdd(...first, shared), edgeAdd(...second, shared)]),
  ];
}

/** The live edges a full reduction keeps that `keep` accepts. */
function reducedEdges(patches: readonly PatchEntry[], keep: (edgeKey: string) => boolean): string[] {
  const full = reducePatches(patches.map((patch) => ({ patch: patch.patch, sha: patch.sha })));
  return [...full.edgeAlive.elements()].filter(keep).sort();
}

describe.each(HISTORIES)('selection reads over a shared legacy add-dot (#1022, B-F-1): %s', (_shape, first, second) => {
  it('a neighbourhood read returns every live incident edge a full reduction keeps', async () => {
    const patches = sharedDotHistory(first, second);
    const store = new InMemoryConeRecordStore();
    const root = await foldSelection(store, patches);
    for (const nodeId of ['a', 'b', 'c']) {
      const expected = reducedEdges(patches, (edgeKey) => {
        const { from, to } = decodeEdgeKey(edgeKey);
        return from === nodeId || to === nodeId;
      });
      const neighbourhood = await new ConeReader(store).neighbourhoodRecords(root, nodeId);
      expect(neighbourhood.edges.map((edge) => edge.edgeKey).sort(), nodeId).toEqual(expected);
    }
  });

  it('each adjacency and label index selects only the owners its subject makes incident', async () => {
    const patches = sharedDotHistory(first, second);
    const store = new InMemoryConeRecordStore();
    const root = await foldSelection(store, patches);
    const selection = new ConeSelectionReader(store);
    const cases: Array<[SelectionIndex, (edgeKey: string) => boolean]> = [
      [SelectionIndex.adjacency('out', 'a'), (edgeKey) => decodeEdgeKey(edgeKey).from === 'a'],
      [SelectionIndex.adjacency('out', 'c'), (edgeKey) => decodeEdgeKey(edgeKey).from === 'c'],
      [SelectionIndex.adjacency('in', 'b'), (edgeKey) => decodeEdgeKey(edgeKey).to === 'b'],
      [SelectionIndex.adjacency('in', 'c'), (edgeKey) => decodeEdgeKey(edgeKey).to === 'c'],
      [SelectionIndex.label('x'), (edgeKey) => decodeEdgeKey(edgeKey).label === 'x'],
      [SelectionIndex.label('y'), (edgeKey) => decodeEdgeKey(edgeKey).label === 'y'],
    ];
    for (const [index, keep] of cases) {
      expect([...(await selection.liveEdges(root, index)).edgeKeys].sort(), index.toString()).toEqual(reducedEdges(patches, keep));
    }
  });
});
