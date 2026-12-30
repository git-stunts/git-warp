// Copied into the packed consumer by smoke-packed-older-versions.sh: asks the installed v21 package
// the questions that older-version-answers.mjs answered, and prints its answers in the same form. The last
// argument has the edge property values, which the public API does not read (see current-edge-values.mjs).
import { Buffer } from 'node:buffer';
import process from 'node:process';
import {
  CompletedObservationReceipt, GitStorage, ObserverIdentity, Optic, Purpose, ReadBudget, Warp, WarpAccessPort, WarpAddress, WarpReadGrant,
} from '@git-stunts/git-warp';

class SmokeAccess extends WarpAccessPort {
  authorizeRead() {
    return Promise.resolve(new WarpReadGrant({ authority: 'older-version-smoke', budget: new ReadBudget({ records: 256, bytes: 1_048_576, work: 100_000 }) }));
  }
}

async function answers(query) {
  const observation = await query.read();
  const values = [];
  for await (const answer of observation) { values.push(answer); }
  const receipt = await observation.receipt;
  if (!(receipt instanceof CompletedObservationReceipt)) {
    throw new Error(`The read did not complete: ${receipt.status} ${JSON.stringify(receipt)}`);
  }
  return values;
}

async function contentOf(query) {
  const [reading] = await answers(query.content());
  if (!reading?.attachment) { return null; }
  const chunks = [];
  for await (const chunk of reading.attachment.open()) { chunks.push(chunk); }
  return Buffer.concat(chunks).toString('utf8');
}

const [repository, graphName, edgeValues] = process.argv.slice(2);
const values = JSON.parse(edgeValues);
const warp = await Warp.open(WarpAddress.of(GitStorage.at(repository), graphName), new SmokeAccess());
try {
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader'))).forPurpose(Purpose.of('smoke', 'compare', 1));
  const nodes = [];
  for (const subject of ['doc:1', 'doc:2', 'doc:3', 'review:1']) {
    const node = query.node(subject);
    const [{ present }] = await answers(node);
    const properties = {};
    for (const key of ['approved', 'pages', 'title']) {
      const [reading] = await answers(node.prop(key));
      properties[key] = reading.present ? reading.value : null;
    }
    nodes.push({ subject, present, properties, content: present ? await contentOf(node) : null });
  }
  const named = ({ from, to, label }) => `${from} ${label} ${to}`;
  const since = new Set((await answers(query.edgesWith({ properties: ['since'] }))).map(named));
  const edges = [];
  for (const label of ['cites', 'reviews']) {
    for (const edge of await answers(query.edgesWith({ label }))) {
      edges.push({ from: edge.from, to: edge.to, label, since: since.has(named(edge)) ? values[named(edge)] : null });
    }
  }
  process.stdout.write(`${JSON.stringify({ nodes, edges }, null, 2)}\n`);
} finally {
  await warp.close();
}
