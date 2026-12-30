// Run in the checkout by smoke-packed-older-versions.sh: prints the value of the edge property `since`
// for each edge of a migrated graph. The public v21 API reads its presence only, not its value (#1277).
import process from 'node:process';
import GitPlumbing from '@git-stunts/plumbing';
import WarpCore from '../../scripts/v18-to-v19/engine/WarpCore.ts';
import GitCasRepositoryAdapter from '../../src/infrastructure/adapters/GitCasRepositoryAdapter.ts';
import GitTimelineHistoryAdapter from '../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import HostClockAdapter from '../../src/infrastructure/adapters/HostClockAdapter.ts';
import HostRandomAdapter from '../../src/infrastructure/adapters/HostRandomAdapter.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import WebCryptoAdapter from '../../src/infrastructure/adapters/WebCryptoAdapter.ts';
import codec from '../../src/infrastructure/codecs/CborCodec.ts';

const [repository, graphName] = process.argv.slice(2);
const plumbing = await GitPlumbing.createDefault({ cwd: repository });
const persistence = new GitTimelineHistoryAdapter({ plumbing });
const clock = new HostClockAdapter();
const runtimeStorage = new GitCasRepositoryAdapter({ plumbing, history: persistence, clock });
try {
  const graph = await WarpCore.open({
    persistence, runtimeStorage, stateCache: null, graphName, writerId: 'smoke-reader', clock, codec,
    commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC, crypto: new WebCryptoAdapter(), random: new HostRandomAdapter(),
  });
  await graph.materialize();
  const values = (await graph.getEdges())
    .filter(({ props }) => 'since' in props)
    .map(({ from, to, label, props }) => [`${from} ${label} ${to}`, props.since]);
  process.stdout.write(`${JSON.stringify(Object.fromEntries(values))}\n`);
} finally {
  await runtimeStorage.close();
  await persistence.close();
}
