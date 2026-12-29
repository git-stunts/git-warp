import { requireCurrentSnapshotAdmission } from '../state/SnapshotAdmission.ts';
import AdjacencyMap from '../../capabilities/AdjacencyMap.ts';
import { ProvenanceIndex } from '../provenance/ProvenanceIndex.ts';
import { buildAdjacency, maxObservedLamportInState } from './MaterializeHelpers.ts';
import type ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';
import ReferenceAdmissionStep from '../ReferenceAdmissionStep.ts';
import type WarpState from '../state/WarpState.ts';
import type { MaterializeResult } from './MaterializeController.ts';
import type {
  WarpStateSnapshotRecord,
} from '../../../ports/WarpStateCachePort.ts';

export type UsableSnapshotRecord = WarpStateSnapshotRecord & {
  state: WarpState;
};

type SnapshotUseOptions = Readonly<{
  receipts: boolean;
}>;

function snapshotHasState(
  snapshot: WarpStateSnapshotRecord | null | undefined,
): snapshot is UsableSnapshotRecord {
  return snapshot !== null && snapshot !== undefined && snapshot.state !== undefined;
}

function receiptsAllowSnapshot(
  snapshot: UsableSnapshotRecord,
  options: SnapshotUseOptions,
): boolean {
  return !options.receipts || snapshot.provenancePosture !== 'degraded';
}

export function canUseSnapshot(
  snapshot: WarpStateSnapshotRecord | null | undefined,
  options: SnapshotUseOptions,
): snapshot is UsableSnapshotRecord {
  if (!snapshotHasState(snapshot)) {
    return false;
  }
  requireCurrentSnapshotAdmission(snapshot);
  return receiptsAllowSnapshot(snapshot, options);
}

/**
 * The materialization of an exact state-cache hit. The hit is not reduced, so
 * its state passes the admission step here as a saved state (#819 F-14, #1313): an owned fact is
 * refused with `E_GRAPH_REFERENCE_ADMISSION_CLOSED` while the gate is closed.
 */
export function snapshotToMaterializeResult(
  snapshot: UsableSnapshotRecord,
  admission?: ReferenceAdmissionPolicy,
): MaterializeResult {
  requireCurrentSnapshotAdmission(snapshot);
  ReferenceAdmissionStep.under(admission).admitState(snapshot.state.references);
  const adjacency = buildAdjacency(snapshot.state);
  return {
    state: snapshot.state,
    stateHash: snapshot.stateHash,
    adjacency: new AdjacencyMap({ outgoing: adjacency.outgoing, incoming: adjacency.incoming }),
    patchCount: 0,
    maxObservedLamport: maxObservedLamportInState(snapshot.state),
    provenanceIndex: new ProvenanceIndex(),
    // State-cache payloads do not yet carry the provenance index itself.
    provenanceDegraded: true,
    frontier: snapshot.coordinate.frontier,
    ceiling: snapshot.coordinate.ceiling,
  };
}
