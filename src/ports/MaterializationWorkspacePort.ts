import type MaterializationCoordinate from '../domain/materialization/MaterializationCoordinate.ts';
import type MaterializationHandle from '../domain/materialization/MaterializationHandle.ts';
import type MaterializationOwnedReferenceMark from '../domain/materialization/MaterializationOwnedReferenceMark.ts';
import type MaterializationRoots from '../domain/materialization/MaterializationRoots.ts';
import type StorageRetentionWitness from '../domain/storage/StorageRetentionWitness.ts';
import type WarpState from '../domain/services/state/WarpState.ts';
import type { ProvenanceIndex } from '../domain/services/provenance/ProvenanceIndex.ts';
import ArtifactStagingPort from './ArtifactStagingPort.ts';

export type MaterializationWorkspaceRoots = Readonly<{
  nodeAliveRoot: string | null;
  edgeAliveRoot: string | null;
  propertiesRoot?: string | null;
  roaringIndexesRoot?: string | null;
}>;

export type PromoteMaterializationRequest = Readonly<{
  coordinate: MaterializationCoordinate;
  roots: MaterializationRoots;
  stateHash: string | null;
  replayBasis?: WarpState;
  /** What the replayed history held; required when no `replayBasis` shows it (#1657). */
  ownedReferences?: MaterializationOwnedReferenceMark;
  provenanceSupport?: ProvenanceIndex;
}>;

/**
 * Operation-scoped retention for materialization roots that are not yet
 * reachable from the final retained materialization handle.
 */
export default abstract class MaterializationWorkspacePort extends ArtifactStagingPort {
  abstract checkpoint(
    _roots: MaterializationWorkspaceRoots,
  ): Promise<StorageRetentionWitness | null>;

  abstract promote(
    _request: PromoteMaterializationRequest,
  ): Promise<MaterializationHandle>;

  abstract release(): Promise<void>;
}
