import { getDefaultRuntimeHostNodePorts } from '../../../src/application/RuntimeHostNodeDefaults.ts';
import PersistenceError from '../../../src/domain/errors/PersistenceError.ts';
import { buildSubstrateVersionRef } from '../../../src/domain/utils/RefLayout.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import GitConeLaneBasisRebuild from '../../../src/infrastructure/adapters/GitConeLaneBasisRebuild.ts';
import GitConePatchFeedAdapter from '../../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import { notFoundError } from '../infrastructure.ts';
import type { CliStorageBinding } from '../shared.ts';

export type ConeRepairPayload = Readonly<{
  type: 'Repair';
  action: 'cone';
  lane: string;
  status: 'completed';
}>;

export default async function repairCone(
  { persistence, runtimeStorage }: CliStorageBinding,
  lane: string,
): Promise<ConeRepairPayload> {
  if (await persistence.readRef(buildSubstrateVersionRef(lane)) === null) {
    throw notFoundError(`Lane not found: ${lane}`);
  }
  if (!(runtimeStorage instanceof GitCasRepositoryAdapter)) {
    throw new PersistenceError('Verified cone repair requires Git storage', 'E_CONE_REBUILD_STORAGE');
  }
  const { codec, crypto, random, commitMessageCodec } = getDefaultRuntimeHostNodePorts();
  const services = await runtimeStorage.createBasisRebuildServices({
    timelineName: lane, codec, crypto, commitMessageCodec,
  });
  await new GitConeLaneBasisRebuild({
    history: persistence,
    strands: services.strands,
    store: new GitConeRecordStoreAdapter({ history: persistence, codec, random }),
    feed: new GitConePatchFeedAdapter({ history: persistence, journal: services.patchJournal, commitMessageCodec }),
  }).run(lane);
  return Object.freeze({ type: 'Repair', action: 'cone', lane, status: 'completed' });
}
