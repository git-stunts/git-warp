import DerivedBasisRebuildRequiredError from '../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import { buildWritersPrefix, parseWriterIdFromRef } from '../../../src/domain/utils/RefLayout.ts';
import GitBasisRefPublication from '../../../src/infrastructure/adapters/GitBasisRefPublication.ts';
import GitCasRepositoryAdapter from '../../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import GitCheckpointRebuild from '../../../src/infrastructure/adapters/GitCheckpointRebuild.ts';
import GitTimelineHistoryAdapter from '../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import defaultCrypto from '../../../src/infrastructure/adapters/NodeCryptoSingleton.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import defaultCodec from '../../../src/infrastructure/codecs/CborCodec.ts';
import type CryptoPort from '../../../src/ports/CryptoPort.ts';
import type RuntimeStorageProviderPort from '../../../src/ports/RuntimeStorageProviderPort.ts';
import type { CheckpointMigrationHistory } from './checkpoint-schema-upgrade.ts';

/** Admits a legacy checkpoint's replacement only after replaying the captured current writer tips. */
export default function openVerifiedCheckpointUpgrade(options: {
  readonly runtimeStorage: RuntimeStorageProviderPort;
  readonly persistence: CheckpointMigrationHistory;
  readonly graphName: string;
  readonly crypto?: CryptoPort;
}): (previous: string, covered: ReadonlyMap<string, string>) => Promise<string> {
  const { runtimeStorage, persistence, graphName, crypto = defaultCrypto } = options;
  return async (previous, covered) => {
    if (!(runtimeStorage instanceof GitCasRepositoryAdapter) || !(persistence instanceof GitTimelineHistoryAdapter)) {
      throw new DerivedBasisRebuildRequiredError(previous);
    }
    const services = runtimeStorage.createMigrationStorageServices({
      timelineName: graphName, codec: defaultCodec, crypto, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC,
    });
    const frontier = await captureCheckpointFrontier(persistence, graphName);
    await requireCoveredHistory({ persistence, frontier, covered, previous });
    return await new GitCheckpointRebuild({
      storage: services, codec: defaultCodec, crypto, publication: new GitBasisRefPublication(persistence),
    }).run({ graph: graphName, frontier, previous });
  };
}

async function captureCheckpointFrontier(persistence: GitTimelineHistoryAdapter, graphName: string): Promise<Map<string, string>> {
  const frontier = new Map<string, string>();
  for (const [ref, sha] of await persistence.readRefTargets(buildWritersPrefix(graphName))) {
    const writer = parseWriterIdFromRef(ref);
    if (writer === null) { throw new DerivedBasisRebuildRequiredError(ref); }
    frontier.set(writer, sha);
  }
  return frontier;
}

async function requireCoveredHistory({ persistence, frontier, covered, previous }: {
  readonly persistence: GitTimelineHistoryAdapter;
  readonly frontier: ReadonlyMap<string, string>;
  readonly covered: ReadonlyMap<string, string>;
  readonly previous: string;
}): Promise<void> {
  for (const [writer, oldTip] of covered) {
    const tip = frontier.get(writer);
    if (tip === undefined || (oldTip !== tip && !await persistence.isAncestor(oldTip, tip))) {
      throw new DerivedBasisRebuildRequiredError(previous);
    }
  }
}
