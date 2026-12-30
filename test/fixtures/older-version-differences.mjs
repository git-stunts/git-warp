// Copied by smoke-packed-older-versions.sh into a directory with a published v18 package: adds the two
// histories that v21 answers in a different way, as docs/migrations/v21/README.md says.
import process from 'node:process';
import { GitGraphAdapter, WarpCore } from '@git-stunts/git-warp';
import GitPlumbing from '@git-stunts/plumbing';

const [repository, graphName] = process.argv.slice(2);
const persistence = new GitGraphAdapter({ plumbing: await GitPlumbing.createDefault({ cwd: repository }) });
const alice = await WarpCore.open({ persistence, graphName, writerId: 'alice' });
await alice.materialize();
await alice.patch((patch) => {
  // doc:3 had a title before it was removed.
  patch.addNode('doc:3');
  // bob added these. v17 and v18 apply the patches of alice first, so they ignore the removals.
  patch.removeEdge('review:1', 'doc:2', 'reviews').removeNode('review:1');
});
