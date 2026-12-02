// Copied into the isolated consumer by smoke-packed-artifact.sh: the /testing composition
// override (#1249) works through installed entry points only, with a deterministic attempt source.
import assert from 'node:assert/strict';
import process from 'node:process';
import {
  GitStorage, RetainedWriteReceipt, Warp, WarpAccessPort, WarpAddress, WarpWriteGrant,
} from '@git-stunts/git-warp';
import { intent } from '@git-stunts/git-warp/advanced';
import { overrideWarpComposition } from '@git-stunts/git-warp/testing';

class SmokeAccess extends WarpAccessPort {
  authorizeWrite(request) {
    return Promise.resolve(new WarpWriteGrant({
      authority: `packed-smoke:${request.writer}`,
      budget: { records: 256, bytes: 1024 * 1024, work: 10_000 },
    }));
  }
}

const [repository, graph] = process.argv.slice(2);
assert.ok(repository && graph, 'Usage: node packed-testing-override.mjs <repo> <graph>');

const access = new SmokeAccess();
assert.throws(() => overrideWarpComposition({}, {}), { code: 'E_WARP_COMPOSITION_ACCESS' });
assert.throws(() => overrideWarpComposition(access, { attempts: 'a'.repeat(32) }), { code: 'E_WARP_COMPOSITION_OVERRIDES' });

const minted = [];
overrideWarpComposition(access, {
  attempts: () => {
    const id = (minted.length + 1).toString(16).padStart(32, 'a');
    minted.push(id);
    return id;
  },
  clock: () => 1_000_000,
});
const warp = await Warp.open(WarpAddress.of(GitStorage.at(repository), graph), access);
try {
  const receipt = await warp.as('override-smoke').execute(intent.node.add({ subject: 'override:one' }));
  assert.ok(receipt instanceof RetainedWriteReceipt, `write was not retained: ${receipt.constructor.name}`);
  assert.ok(minted.length > 0, 'the write did not use the override attempt source');
} finally {
  await warp.close();
}
