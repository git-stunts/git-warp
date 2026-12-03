import type PatchEntry from '../../artifacts/PatchEntry.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import ReferenceAttach from '../../types/ops/ReferenceAttach.ts';
import ConeAdjacencyRegistrar from './ConeAdjacencyRegistrar.ts';
import ConeAdmissionIndexer from './ConeAdmissionIndexer.ts';
import ConeConcurrencyFold from './ConeConcurrencyFold.ts';
import ConeDotLedger from './ConeDotLedger.ts';
import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import ConeFolded from './ConeFolded.ts';
import type ConeFoldSession from './ConeFoldSession.ts';
import ConeFootprint from './ConeFootprint.ts';
import type ConeNodeRecord from './ConeNodeRecord.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';
import ConeSharedDotObstruction from './ConeSharedDotObstruction.ts';
import ConePreparedRecords from './ConePreparedRecords.ts';
import ConeRecoveryObstruction from './ConeRecoveryObstruction.ts';
import ConeSelectionIndexer from './ConeSelectionIndexer.ts';
import ConeWorkspace from './ConeWorkspace.ts';

/**
 * Folds one patch into a cone session.
 *
 * The fold reads only the records the patch's footprint names, settles its
 * dot claims, applies the patch through the reducer over a workspace of
 * those records, folds its register writes and lifecycle effects into the
 * concurrency those records retain, restores selected evicted values from
 * directly addressed patches, registers newly recorded edges with
 * their endpoints, indexes its entity admissions, keeps the liveness
 * selection blocks of its changed dot pages current, and stages exactly the
 * records that changed. Work follows the patch footprint and its retained
 * evidence, with at most sixteen source reads per affected register, never
 * a graph-wide history walk.
 */
export default class ConeFold {
  /** Folds `entry`, or returns the obstruction that stops it without staging anything. */
  static async fold(session: ConeFoldSession, entry: PatchEntry): Promise<ConeFolded | ConeSharedDotObstruction | ConeRecoveryObstruction> {
    refuseReferences(entry);
    const footprint = ConeFootprint.of(entry.patch);
    const snapshot = await session.read(footprint.recordKeys());
    const dots = ConeDotLedger.settle(snapshot, footprint, entry.sha);
    if (dots instanceof ConeSharedDotObstruction) {
      return dots;
    }
    const workspace = ConeWorkspace.hydrate(snapshot, footprint);
    workspace.apply(entry);
    const concurrency = ConeConcurrencyFold.of(entry, session.implicitObservation(entry.patch.writer));
    const prepared = await ConePreparedRecords.of(workspace, concurrency, session);
    if (prepared instanceof ConeRecoveryObstruction) {
      return prepared;
    }
    const { nodes, edges } = prepared;
    const adjacency = await ConeAdjacencyRegistrar.register(session, nodes, createdEdges(snapshot, edges));
    const changed = [
      ...changedNodes(snapshot, adjacency.nodes),
      ...changedEdges(snapshot, edges),
      ...dots,
      ...adjacency.pages,
      ...await ConeAdmissionIndexer.index(session, entry),
      ...await ConeSelectionIndexer.index(session, dots),
    ];
    await session.stage(changed);
    return new ConeFolded(entry.sha, changed.length);
  }
}

/** Cone records have no graph-reference record family yet, so folding a reference would drop its facts (#819). */
function refuseReferences(entry: PatchEntry): void {
  if (entry.patch.ops.some((op) => op instanceof ReferenceAttach)) {
    throw new ConeRecordError('Cone records cannot hold graph references yet', { code: 'E_CONE_REFERENCES_UNSUPPORTED', context: { sha: entry.sha } });
  }
}

/** Edge keys whose record this patch creates; only those join adjacency. */
function createdEdges(snapshot: ConeRecordSnapshot, edges: readonly ConeEdgeRecord[]): string[] {
  return edges
    .filter((edge) => snapshot.storedEdge(edge.edgeKey) === null && !edge.isEmpty())
    .map((edge) => edge.edgeKey);
}

function changedNodes(snapshot: ConeRecordSnapshot, nodes: readonly ConeNodeRecord[]): ConeNodeRecord[] {
  return nodes.filter((node) => !node.equals(snapshot.node(node.nodeId)));
}

function changedEdges(snapshot: ConeRecordSnapshot, edges: readonly ConeEdgeRecord[]): ConeEdgeRecord[] {
  return edges.filter((edge) => !edge.equals(snapshot.edge(edge.edgeKey)));
}
