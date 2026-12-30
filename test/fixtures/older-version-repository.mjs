// Copied by smoke-packed-older-versions.sh into a directory with one published v16, v17 or v18 package:
// writes a graph with the API of that version.
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { GitGraphAdapter, WarpCore } from '@git-stunts/git-warp';
import GitPlumbing from '@git-stunts/plumbing';

const [repository, graphName] = process.argv.slice(2);
execFileSync('git', ['init', '-q', repository]);
execFileSync('git', ['-C', repository, 'config', 'user.name', 'Older version smoke']);
execFileSync('git', ['-C', repository, 'config', 'user.email', 'older-version@example.invalid']);
const persistence = new GitGraphAdapter({ plumbing: await GitPlumbing.createDefault({ cwd: repository }) });
const open = (writerId) => WarpCore.open({ persistence, graphName, writerId });

const alice = await open('alice');
await alice.patch((patch) => {
  patch.addNode('doc:1').setProperty('doc:1', 'title', 'one');
  patch.addNode('doc:2').setProperty('doc:2', 'pages', 7);
  patch.addNode('doc:3').setProperty('doc:3', 'title', 'gone');
  patch.addEdge('doc:1', 'doc:2', 'cites').setEdgeProperty('doc:1', 'doc:2', 'cites', 'since', '2020');
  patch.addEdge('doc:2', 'doc:3', 'cites');
});
await alice.materialize();
await alice.patch(async (patch) => {
  await patch.attachContent('doc:1', 'text of doc 1', { mime: 'text/plain' });
});
await alice.materialize();
await alice.patch((patch) => { patch.removeEdge('doc:2', 'doc:3', 'cites').removeNode('doc:3'); });
await alice.materialize();
await alice.createCheckpoint();
// The checkpoint does not hold these writes, so a migration must also read the writer chains.
await alice.patch((patch) => { patch.setProperty('doc:1', 'title', 'one, second edition'); });
const bob = await open('bob');
await bob.materialize();
await bob.patch((patch) => {
  patch.addNode('review:1').setProperty('review:1', 'approved', true).setProperty('doc:2', 'pages', 8);
  patch.addEdge('review:1', 'doc:2', 'reviews');
});
