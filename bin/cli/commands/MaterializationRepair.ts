import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import PersistenceError from '../../../src/domain/errors/PersistenceError.ts';
import { buildWritersPrefix, parseWriterIdFromRef } from '../../../src/domain/utils/RefLayout.ts';
import GitBasisRefPublication from '../../../src/infrastructure/adapters/GitBasisRefPublication.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import GitCheckpointRebuild from '../../../src/infrastructure/adapters/GitCheckpointRebuild.ts';
import type { CliStorageBinding } from '../shared.ts';
import { openGraph } from '../shared.ts';
import type { CliOptions } from '../types.ts';

export type MaterializationRepairPayload = Readonly<{
  readonly type: 'Repair';
  readonly action: 'materialization';
  readonly lane: string;
  readonly status: 'completed';
}>;

export default async function prepareMaterialization(
  options: CliOptions,
  lane: string,
): Promise<MaterializationRepairPayload> {
  const { graph } = await openGraph(options);
  await graph.materialize();
  await graph.createCheckpoint();
  return completedRepair(lane);
}

export async function rebuildObsoleteCheckpoint(
  { persistence, runtimeStorage }: CliStorageBinding,
  lane: string,
): Promise<MaterializationRepairPayload> {
  if (!(runtimeStorage instanceof GitCasRepositoryAdapter)) {
    throw new PersistenceError('Verified checkpoint repair requires Git storage', 'E_CHECKPOINT_REBUILD_STORAGE');
  }
  const { codec, crypto, commitMessageCodec } = getDefaultRuntimeHostNodePorts();
  const services = await runtimeStorage.createCheckpointRebuildServices({
    timelineName: lane, codec, crypto, commitMessageCodec,
  });
  const frontier = new Map<string, string>();
  for (const [ref, sha] of await persistence.readRefTargets(buildWritersPrefix(lane))) {
    const writer = parseWriterIdFromRef(ref);
    if (writer === null) {
      throw new PersistenceError('Invalid writer ref in checkpoint rebuild frontier', 'E_CHECKPOINT_REBUILD_VERIFICATION', {
        context: { ref },
      });
    }
    frontier.set(writer, sha);
  }
  await new GitCheckpointRebuild({
    storage: services, codec, crypto, publication: new GitBasisRefPublication(persistence),
  }).run({ graph: lane, frontier, previous: await services.checkpoints.resolveHead(lane) });
  return completedRepair(lane);
}

function completedRepair(lane: string): MaterializationRepairPayload {
  return Object.freeze({
    type: 'Repair',
    action: 'materialization',
    lane,
    status: 'completed',
  });
}
