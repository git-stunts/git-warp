import { expect } from 'vitest';
import type ConeRecordStorePort from '../../src/ports/ConeRecordStorePort.ts';
import type PatchEntry from '../../src/domain/artifacts/PatchEntry.ts';
import ConeEntityAdmissionInventory from '../../src/domain/entity/ConeEntityAdmissionInventory.ts';
import ConeBasis from '../../src/domain/services/cone/ConeBasis.ts';
import ConeFrontier from '../../src/domain/services/cone/ConeFrontier.ts';
import ConeWriterPosition from '../../src/domain/services/cone/ConeWriterPosition.ts';
import { entityAdmissionsFromPatch } from '../../src/domain/entity/EntityAdmissionPatchReader.ts';
import type RetainedEntityAdmission from '../../src/domain/entity/RetainedEntityAdmission.ts';
import SelectionIndex from '../../src/domain/retained/SelectionIndex.ts';
import ConeReader from '../../src/domain/services/cone/ConeReader.ts';
import ConeSelectionReader from '../../src/domain/services/cone/ConeSelectionReader.ts';
import type { ConeDirection } from '../../src/domain/services/cone/ConeRecordKey.ts';
import type ConeRoot from '../../src/domain/services/cone/ConeRoot.ts';
import { decodeEdgeKey } from '../../src/domain/services/KeyCodec.ts';
import { createStateReader } from '../../src/domain/services/state/StateReader.ts';
import type WarpState from '../../src/domain/services/state/WarpState.ts';
import type { VisibleNodeView } from '../../src/domain/types/VisibleNodeView.ts';
import type { VisibleStateReader } from '../../src/domain/types/VisibleStateReader.ts';

/**
 * Compares the cone admission index with a scan of every writer chain: the
 * same admissions, values and descending deterministic event order, read in
 * pages smaller than the chains. Returns the admissions compared.
 */
export async function assertConeAdmissionsEquivalent(
  history: { readonly seed: number; readonly chains: ReadonlyMap<string, readonly PatchEntry[]> },
  cone: { store: ConeRecordStorePort; root: ConeRoot },
): Promise<number> {
  const scanned = [...history.chains.values()].flat()
    .flatMap((entry) => [...entityAdmissionsFromPatch(entry)])
    .sort((left, right) => right.compare(left));
  const positions = new Map<string, ConeWriterPosition>();
  for (const [writerId, entries] of history.chains) {
    const tip = entries.at(-1);
    if (tip !== undefined) {
      positions.set(writerId, new ConeWriterPosition(tip.sha, tip.patch.lamport));
    }
  }
  const basis = new ConeBasis(cone.root, new ConeFrontier(positions));
  const merge = await new ConeEntityAdmissionInventory({ reader: new ConeReader(cone.store), page: 3 }).open(basis, null);
  const indexed: RetainedEntityAdmission[] = [];
  for (let next = await merge.next(); next !== null; next = await merge.next()) {
    indexed.push(next);
  }
  expect(indexed, `admission inventory, seed ${history.seed}`).toEqual(scanned);
  return indexed.length;
}

/** The element universe a cone is compared over. */
export type ConeUniverse = { readonly seed: number; readonly nodeIds: readonly string[]; readonly edgeKeys: readonly string[] };

function normalizedView(view: VisibleNodeView | null): VisibleNodeView | null {
  if (view === null) {
    return null;
  }
  const order = (left: { nodeId: string; label: string }, right: { nodeId: string; label: string }): number =>
    `${left.nodeId}\0${left.label}`.localeCompare(`${right.nodeId}\0${right.label}`);
  return { ...view, outgoing: [...view.outgoing].sort(order), incoming: [...view.incoming].sort(order) };
}

/**
 * Compares liveness, properties and neighbourhood of every entity in the
 * universe between a full reduction and a cone. Returns the entities compared.
 */
export async function assertConeEquivalent(history: ConeUniverse, full: WarpState, cone: { store: ConeRecordStorePort; root: ConeRoot }): Promise<number> {
  const fullReader: VisibleStateReader = createStateReader(full);
  const reader = new ConeReader(cone.store);
  for (const nodeId of history.nodeIds) {
    const record = await reader.node(cone.root, nodeId);
    expect(record.isAlive(), `node ${nodeId} liveness, seed ${history.seed}`).toBe(full.nodeAlive.contains(nodeId));
    const neighbourhood = await reader.neighbourhood(cone.root, nodeId);
    expect(neighbourhood.hasNode(nodeId)).toBe(fullReader.hasNode(nodeId));
    const fullView = fullReader.inspectNode(nodeId);
    expect(normalizedView(neighbourhood.inspectNode(nodeId)), `node ${nodeId} view, seed ${history.seed}`).toEqual(normalizedView(fullView));
    for (const neighbour of fullView?.outgoing ?? []) {
      expect(neighbourhood.getEdgeProps(nodeId, neighbour.nodeId, neighbour.label))
        .toEqual(fullReader.getEdgeProps(nodeId, neighbour.nodeId, neighbour.label));
    }
    await assertAdjacencyComplete(new ConeSelectionReader(cone.store), cone.root, { history, full, nodeId });
  }
  for (const edgeKey of history.edgeKeys) {
    expect((await reader.edge(cone.root, edgeKey)).isAlive(), `edge liveness, seed ${history.seed}`).toBe(full.edgeAlive.contains(edgeKey));
  }
  return history.nodeIds.length + history.edgeKeys.length;
}

/**
 * The adjacency selection blocks (#816 S2), intersected with edge liveness,
 * name exactly the edges the full state keeps alive with this node at that
 * end, each once.
 */
async function assertAdjacencyComplete(
  selection: ConeSelectionReader,
  root: ConeRoot,
  context: { readonly history: ConeUniverse; readonly full: WarpState; readonly nodeId: string },
): Promise<void> {
  const directions: readonly ConeDirection[] = ['out', 'in'];
  for (const direction of directions) {
    const selected = await selection.liveEdges(root, SelectionIndex.adjacency(direction, context.nodeId));
    const expected = [...context.full.edgeAlive.entries.keys()].filter((edgeKey) => {
      const { from, to } = decodeEdgeKey(edgeKey);
      return (direction === 'out' ? from : to) === context.nodeId && context.full.edgeAlive.contains(edgeKey);
    });
    expect([...selected.edgeKeys].sort(), `${direction} adjacency of ${context.nodeId}, seed ${context.history.seed}`).toEqual(expected.sort());
  }
}

