import type MaterializationCoordinate from '../../domain/materialization/MaterializationCoordinate.ts';
import type MaterializationHandle from '../../domain/materialization/MaterializationHandle.ts';
import type { ProvenanceIndex } from '../../domain/services/provenance/ProvenanceIndex.ts';
import type WarpState from '../../domain/services/state/WarpState.ts';
import {
  materializationRootsWithIndexes,
  prepareMaterializationIndexRoots,
} from '../../domain/services/controllers/MaterializationIndexRoots.ts';
import type IndexStorePort from '../../ports/IndexStorePort.ts';
import type MaterializationWorkspacePort from '../../ports/MaterializationWorkspacePort.ts';

type CheckpointReplay = Readonly<{
  coordinate: MaterializationCoordinate;
  state: WarpState;
  stateHash: string;
  provenanceIndex?: ProvenanceIndex;
}>;

export async function retainIndexedCheckpointMaterialization({ replay, indexStore, workspace }: {
  readonly replay: CheckpointReplay;
  readonly indexStore: IndexStorePort;
  readonly workspace: MaterializationWorkspacePort;
}): Promise<MaterializationHandle> {
  const prepared = await prepareMaterializationIndexRoots({ state: replay.state, store: indexStore, workspace });
  return await workspace.promote({ ...checkpointReplayRequest(replay), roots: materializationRootsWithIndexes(prepared) });
}

export function checkpointReplayRequest({ coordinate, state, stateHash, provenanceIndex }: CheckpointReplay) {
  return {
    coordinate,
    stateHash,
    replayBasis: state,
    ...(provenanceIndex === undefined ? {} : { provenanceSupport: provenanceIndex }),
  };
}
