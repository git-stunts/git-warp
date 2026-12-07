import MaterializationCoordinate from '../../domain/materialization/MaterializationCoordinate.ts';
import type MaterializationHandle from '../../domain/materialization/MaterializationHandle.ts';
import { unavailableMaterializationRoots } from '../../domain/materialization/UnavailableMaterializationRoots.ts';
import type { ProvenanceIndex } from '../../domain/services/provenance/ProvenanceIndex.ts';
import type WarpState from '../../domain/services/state/WarpState.ts';
import {
  materializationRootsWithIndexes,
  prepareMaterializationIndexRoots,
} from '../../domain/services/controllers/MaterializationIndexRoots.ts';
import { completeWithCleanup } from './OperationCleanup.ts';
import type IndexStorePort from '../../ports/IndexStorePort.ts';
import type MaterializationStorePort from '../../ports/MaterializationStorePort.ts';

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
    coordinate, stateHash, replayBasis: state,
    ...(provenanceIndex === undefined ? {} : { provenanceSupport: provenanceIndex }),
  };
  if (indexStore === undefined) {
    return await materializations.retain({ ...replay, roots: unavailableMaterializationRoots() });
  }
  const workspace = await materializations.openWorkspace(coordinate);
  return await completeWithCleanup(async () => {
    const prepared = await prepareMaterializationIndexRoots({ state, store: indexStore, workspace });
    return await workspace.promote({ ...replay, roots: materializationRootsWithIndexes(prepared) });
  }, async () => await workspace.release(),
  'checkpoint migration and workspace release both failed');
}
