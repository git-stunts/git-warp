// Copied into the isolated consumer by smoke-packed-artifact.sh (#819, #1285 ruling).
// An installed caller tells each graph-reference error apart by its documented
// `code` and `kind`, without importing an error class: the package root exports none.
import assert from 'node:assert/strict';
import process from 'node:process';
import * as root from '@git-stunts/git-warp';
import {
  GitStorage, LiveGraphReference, OwnedGraphReference, Warp, WarpAccessPort, WarpAddress, WarpWriteGrant,
} from '@git-stunts/git-warp';
import { intent } from '@git-stunts/git-warp/advanced';

class SmokeAccess extends WarpAccessPort {
  authorizeWrite(request) {
    return Promise.resolve(new WarpWriteGrant({
      authority: `packed-smoke:${request.writer}`,
      budget: { records: 256, bytes: 1024 * 1024, work: 10_000 },
    }));
  }
}

/** The caller's dispatch: the documented code and kind name the refusal. */
function graphReferenceRefusal(error) {
  if (error?.code === 'E_REFERENCE_OWNERSHIP_REFUSED') { return `ownership:${error.kind}`; }
  if (typeof error?.code === 'string' && error.code.startsWith('E_GRAPH_REFERENCE_')) { return `reference:${error.kind}`; }
  return 'other';
}

async function refusalOf(action) {
  try {
    await action();
  } catch (error) {
    return graphReferenceRefusal(error);
  }
  return 'none';
}

assert.equal('GraphReferenceError' in root, false, 'GraphReferenceError must stay internal');
assert.equal('ReferenceOwnershipError' in root, false, 'ReferenceOwnershipError must stay internal');
assert.equal(await refusalOf(() => LiveGraphReference.of({ graph: '' })), 'reference:invalid');

const [repository, graph] = process.argv.slice(2);
assert.ok(repository && graph, 'Usage: node packed-graph-reference-errors.mjs <repo> <graph>');
const warp = await Warp.open(WarpAddress.of(GitStorage.at(repository), graph), new SmokeAccess());
try {
  await warp.as('reference-smoke').execute(intent.node.add({ subject: 'user:owner' }));
  const reference = OwnedGraphReference.of({ graph: 'team/child', commitment: 'ab'.repeat(32) });
  assert.equal(await refusalOf(() => warp.as('reference-smoke').execute(
    intent.node.attachReference({ subject: 'user:owner', slot: 'child', reference }))), 'reference:admission-closed');
  const live = await warp.as('reference-smoke').execute(intent.node.attachReference({
    subject: 'user:owner', slot: 'mirror', reference: LiveGraphReference.of({ graph: 'team/live' }),
  }));
  assert.equal(live.outcome.kind, 'derived');
} finally {
  await warp.close();
}
process.stdout.write('{"graphReferenceErrors":"dispatched by code and kind"}\n');
