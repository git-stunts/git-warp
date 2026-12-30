import type PatchEntry from '../../artifacts/PatchEntry.ts';
import ConeAdmissionIndexer from './ConeAdmissionIndexer.ts';
import ConeConcurrencyFold from './ConeConcurrencyFold.ts';
import ConeDirectoryCapacityObstruction from './ConeDirectoryCapacityObstruction.ts';
import ConeDotLedger from './ConeDotLedger.ts';
import type ConeDotPage from './ConeDotPage.ts';
import ConeFolded from './ConeFolded.ts';
import ConeOwnedReferenceObstruction from './ConeOwnedReferenceObstruction.ts';
import ConeFoldedElements from './ConeFoldedElements.ts';
import type ConeFoldSession from './ConeFoldSession.ts';
import ConeFootprint from './ConeFootprint.ts';
import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import type ConeNodeRecord from './ConeNodeRecord.ts';
import type { ConeRecord } from './ConeRecord.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';
import ConeRecordOverBound from './ConeRecordOverBound.ts';
import ConeSharedDotObstruction from './ConeSharedDotObstruction.ts';
import ConePreparedRecords from './ConePreparedRecords.ts';
import ConeRecoveryObstruction from './ConeRecoveryObstruction.ts';
import ConeSelectionIndexer from './ConeSelectionIndexer.ts';
import ConeEdgePostingIndexer from './ConeEdgePostingIndexer.ts';
import ConeWorkspace from './ConeWorkspace.ts';

/** What one fold returns: the folded patch, or the obstruction that stopped it. */
type ConeFoldOutcome = ConeFolded | ConeSharedDotObstruction | ConeRecoveryObstruction | ConeOwnedReferenceObstruction | ConeDirectoryCapacityObstruction;

/**
 * Folds one patch into a cone session.
 *
 * Owned-reference admission (#819, F-8) runs first: a patch with an owned
 * attach, or records that already hold an owned fact, stop the fold with a
 * `ConeOwnedReferenceObstruction` while the gate is closed. The fold then
 * reads only the records the patch's footprint names, settles its dot claims, applies the patch through the reducer over a workspace of
 * those records, folds its register writes and lifecycle effects into the
 * concurrency those records retain, restores selected evicted values from
 * directly addressed patches, keeps the graph-reference records of attached
 * owners (#819), indexes its entity admissions, keeps the liveness selection
 * blocks of its changed dot pages and the adjacency and edge-label blocks of
 * its edges' representatives current (#816), keeps the presence blocks of
 * the property keys and byte content of its nodes and edges current (#1293), keeps the posting lists of the
 * edges whose listing or liveness it moves current (#1437), and stages exactly the records
 * that changed. A selection directory or edge posting record that the store's reader would
 * refuse stops the fold with a `ConeDirectoryCapacityObstruction` before
 * anything is staged (#1292 F-1). Work follows the patch footprint and its retained
 * evidence, with at most sixteen source reads per affected register, never
 * a graph-wide history walk.
 */
export default class ConeFold {
  /** Folds `entry`, or returns the obstruction that stops it without staging anything. */
  static async fold(session: ConeFoldSession, entry: PatchEntry): Promise<ConeFoldOutcome> {
    const refusedPatch = session.admission.patchObstruction(entry.patch, entry.sha);
    return refusedPatch === null ? await ConeFold.#foldAdmitted(session, entry) : new ConeOwnedReferenceObstruction(refusedPatch);
  }

  /** Folds a patch that owned-reference admission admits. */
  static async #foldAdmitted(session: ConeFoldSession, entry: PatchEntry): Promise<ConeFoldOutcome> {
    const footprint = ConeFootprint.of(entry.patch);
    const snapshot = await session.read(footprint.recordKeys());
    const dots = ConeDotLedger.settle(snapshot, footprint, entry.sha);
    if (dots instanceof ConeSharedDotObstruction) {
      return dots;
    }
    const workspace = admittedWorkspace(session, { snapshot, footprint, entry });
    if (workspace instanceof ConeOwnedReferenceObstruction) {
      return workspace;
    }
    const concurrency = ConeConcurrencyFold.of(entry, session.implicitObservation(entry.patch.writer));
    const prepared = await ConePreparedRecords.of({ workspace, before: snapshot }, concurrency, session);
    if (prepared instanceof ConeRecoveryObstruction) {
      return prepared;
    }
    return await ConeFold.#stageChanged(session, entry, { snapshot, workspace, dots, prepared });
  }

  /**
   * Stages the records the patch changed, or returns the obstruction when a
   * selection directory or edge posting record would break the decode bound (#1292 F-1, #1437).
   */
  static async #stageChanged(session: ConeFoldSession, entry: PatchEntry, fold: {
    readonly snapshot: ConeRecordSnapshot;
    readonly workspace: ConeWorkspace;
    readonly dots: readonly ConeDotPage[];
    readonly prepared: ConePreparedRecords;
  }): Promise<ConeFolded | ConeDirectoryCapacityObstruction> {
    const { snapshot, workspace, dots, prepared: { nodes, edges } } = fold;
    const indexed = await indexRecords(session, new ConeFoldedElements({ session, before: snapshot, nodes, edges, dots }));
    if (indexed instanceof ConeRecordOverBound) {
      return new ConeDirectoryCapacityObstruction({ patchSha: entry.sha, overBound: indexed });
    }
    const changed = [
      ...changedNodes(snapshot, nodes),
      ...changedEdges(snapshot, edges),
      ...workspace.referenceRecords().filter((record) => !record.equals(snapshot.references(record.element))),
      ...dots,
      ...await ConeAdmissionIndexer.index(session, entry),
      ...indexed,
    ];
    await session.stage(changed);
    return new ConeFolded(entry.sha, changed.length);
  }
}

/**
 * A workspace over the footprint's records with the patch applied, or the
 * obstruction when those records already hold an owned fact that admission
 * refuses (#819, F-8).
 */
function admittedWorkspace(
  session: ConeFoldSession,
  fold: { readonly snapshot: ConeRecordSnapshot; readonly footprint: ConeFootprint; readonly entry: PatchEntry },
): ConeWorkspace | ConeOwnedReferenceObstruction {
  const workspace = ConeWorkspace.hydrate(fold.snapshot, fold.footprint);
  const refusedRecords = session.admission.stateObstruction(workspace.references());
  if (refusedRecords !== null) {
    return new ConeOwnedReferenceObstruction(refusedRecords);
  }
  workspace.apply(fold.entry, session.admission);
  return workspace;
}

function changedNodes(snapshot: ConeRecordSnapshot, nodes: readonly ConeNodeRecord[]): ConeNodeRecord[] {
  return nodes.filter((node) => !node.equals(snapshot.node(node.nodeId)));
}

function changedEdges(snapshot: ConeRecordSnapshot, edges: readonly ConeEdgeRecord[]): ConeEdgeRecord[] {
  return edges.filter((edge) => !edge.equals(snapshot.edge(edge.edgeKey)));
}

/** The selection and edge posting records of one fold, or the first of them that the store's reader would refuse. */
async function indexRecords(session: ConeFoldSession, folded: ConeFoldedElements): Promise<readonly ConeRecord[] | ConeRecordOverBound> {
  const selection = await ConeSelectionIndexer.index(session, folded);
  if (selection instanceof ConeRecordOverBound) {
    return selection;
  }
  const postings = await ConeEdgePostingIndexer.index(session, folded);
  return postings instanceof ConeRecordOverBound ? postings : [...selection, ...postings];
}
