import GitCheckpointRebuild from '../../src/infrastructure/adapters/GitCheckpointRebuild.ts';
import GitBasisRefPublication from '../../src/infrastructure/adapters/GitBasisRefPublication.ts';
import GitCasRepositoryAdapter from '../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import { openDefaultGitPlumbing } from '../../src/infrastructure/adapters/GitPlumbingRuntimeAdapter.ts';
import GitTimelineHistoryAdapter from '../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import { getDefaultRuntimeHostNodePorts } from '../../src/application/RuntimeHostNodeDefaults.ts';
import { JOURNAL_GRAPH } from './GitStorageJournalFixture.ts';

/** Makes the checkpoint as the bounded-basis repair does. */
export async function rebuildCheckpoint(cwd: string, tips: ReadonlyMap<string, string>): Promise<void> {
  const { codec, crypto, commitMessageCodec, clock } = getDefaultRuntimeHostNodePorts();
  const plumbing = await openDefaultGitPlumbing(cwd);
  const history = new GitTimelineHistoryAdapter({ plumbing });
  const repository = new GitCasRepositoryAdapter({ plumbing, history, clock });
  try {
    const storage = await repository.createBasisRebuildServices({ timelineName: JOURNAL_GRAPH, codec, crypto, commitMessageCodec });
    const publication = new GitBasisRefPublication(history);
    await new GitCheckpointRebuild({ storage, codec, crypto, publication }).run({
      graph: JOURNAL_GRAPH, frontier: new Map(tips), previous: await storage.checkpoints.resolveHead(JOURNAL_GRAPH),
    });
  } finally {
    await repository.close();
    await history.close();
  }
}
