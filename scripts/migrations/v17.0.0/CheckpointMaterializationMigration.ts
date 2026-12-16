import MaterializationCoordinate from '../../../src/domain/materialization/MaterializationCoordinate.ts';
import type MaterializationHandle from '../../../src/domain/materialization/MaterializationHandle.ts';
import { unavailableMaterializationRoots } from '../../../src/domain/materialization/UnavailableMaterializationRoots.ts';
import type { ProvenanceIndex } from '../../../src/domain/services/provenance/ProvenanceIndex.ts';
import type WarpState from '../../../src/domain/services/state/WarpState.ts';
import { checkpointReplayRequest, retainIndexedCheckpointMaterialization } from '../../../src/infrastructure/adapters/CheckpointMaterializationRebuild.ts';
import { completeWithCleanup } from '../../../src/infrastructure/adapters/OperationCleanup.ts';
import type IndexStorePort from '../../../src/ports/IndexStorePort.ts';
import type MaterializationStorePort from '../../../src/ports/MaterializationStorePort.ts';

/** Retains migrated state and optionally rebuilds current indexes from authority. */
export async function retainMigratedCheckpoint(options: {
  materializations: MaterializationStorePort;
  state: WarpState;
  frontier: Map<string, string>;
  indexStore?: IndexStorePort;
  stateHash: string;
  provenanceIndex?: ProvenanceIndex;
}): Promise<MaterializationHandle> {
  const { state, stateHash, indexStore, materializations, provenanceIndex } = options;
  const coordinate = new MaterializationCoordinate({ frontier: options.frontier, ceiling: null });
  const replay = {
    coordinate,
    state,
    stateHash,
    ...(provenanceIndex === undefined ? {} : { provenanceIndex }),
  };
  if (indexStore === undefined) {
    return await materializations.retain({ ...checkpointReplayRequest(replay), roots: unavailableMaterializationRoots() });
  }
  const workspace = await materializations.openWorkspace(coordinate);
  return await completeWithCleanup(
    async () => await retainIndexedCheckpointMaterialization({ replay, indexStore, workspace }),
    async () => await workspace.release(),
    'checkpoint migration and workspace release both failed',
  );
}
