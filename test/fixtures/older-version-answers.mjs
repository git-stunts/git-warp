// Copied by smoke-packed-older-versions.sh into a directory with one published v16, v17 or v18 package:
// prints that version's answers about a graph as JSON.
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { GitGraphAdapter, WarpCore } from '@git-stunts/git-warp';
import GitPlumbing from '@git-stunts/plumbing';

const [repository, graphName] = process.argv.slice(2);
const persistence = new GitGraphAdapter({ plumbing: await GitPlumbing.createDefault({ cwd: repository }) });
const reader = await WarpCore.open({ persistence, graphName, writerId: 'alice' });
await reader.materialize();
const nodes = [];
for (const subject of ['doc:1', 'doc:2', 'doc:3', 'review:1']) {
  const present = await reader.hasNode(subject);
  const all = present ? await reader.getNodeProps(subject) : {};
  const stored = all instanceof Map ? Object.fromEntries(all) : all;
  const properties = Object.fromEntries(['approved', 'pages', 'title'].map((key) => [key, stored[key] ?? null]));
  const content = present ? await reader.getContent(subject) : null;
  nodes.push({ subject, present, properties, content: content === null ? null : Buffer.from(content).toString('utf8') });
}
const edges = (await reader.getEdges())
  .map(({ from, to, label, props }) => ({ from, to, label, since: props.since ?? null }))
  .sort((left, right) => (`${left.from} ${left.label}` < `${right.from} ${right.label}` ? -1 : 1));
process.stdout.write(`${JSON.stringify({ nodes, edges }, null, 2)}\n`);
