// Phase 1 executable specification (target v21.0.0 core workflow).
// Exercises warp.id(), createNode, putNode, patchNode + Intent.unset(), unlink,
// live prefix scans, before/after transitions, and .get()/.read() parity.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { Warp, Intent } from '@git-stunts/git-warp';

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

const repo = await mkdtemp(join(tmpdir(), 'git-warp-spec-01-'));

try {
  execFileSync('git', ['init', '-q'], { cwd: repo, env: GIT_ENV });
  const warp = await Warp.openLocal('tasks', { at: repo });

  try {
    const owner = warp.as('alice');
    const createdId = warp.id('task');
    assert.ok(createdId.startsWith('task:'));

    // Pre-minted ID allows intra-batch linking in one atomic commit.
    const first = await owner.commit([
      Intent.createNode(createdId, { title: 'Draft contract', status: 'todo', temp: 'drop-me' }),
      Intent.createNode('task:review', { title: 'Review contract', status: 'todo' }),
      Intent.link('task:review', 'depends-on', createdId),
    ]);

    // createNode refuses when the node is already alive in the writer's observed basis.
    const duplicate = await owner.tryCommit(
      Intent.createNode(createdId, { title: 'Duplicate' }),
    );
    assert.equal(duplicate.status, 'unpublished');
    assert.equal(duplicate.publicationStatus, 'unpublished');

    // Explicit property deletion via Intent.unset() without overloading null/undefined.
    const patched = await owner.commit(
      Intent.patchNode(createdId, { status: 'active', temp: Intent.unset() }),
    );
    assert.equal(patched.publicationStatus, 'published');

    // Read both sides of the transition via saved.before and saved.after.
    const beforePatch = await warp.at(patched.before).node(createdId).get();
    const afterPatch = await warp.at(patched.after).node(createdId).get();
    assert.equal(beforePatch?.props.status, 'todo');
    assert.equal(beforePatch?.props.temp, 'drop-me');
    assert.equal(afterPatch?.props.status, 'active');
    assert.equal(Object.hasOwn(afterPatch?.props ?? {}, 'temp'), false);

    // putNode replaces the observed property set on an existing node.
    await owner.commit(Intent.putNode(createdId, { title: 'Final contract' }));
    const replaced = await warp.node(createdId).get();
    assert.deepEqual(replaced?.props, { title: 'Final contract' });

    // Strict parity between .get() and .read(), with receipt exposed on the snapshot.
    const readOutcome = await warp.node(createdId).read();
    assert.equal(readOutcome.ok, true);
    assert.deepEqual(readOutcome.value?.props, replaced?.props);
    assert.ok(replaced?.receipt !== undefined);

    // Established absence returns null on .get() and completed null on .read().
    assert.equal(await warp.node('task:does-not-exist').get(), null);
    const missingOutcome = await warp.node('task:does-not-exist').read();
    assert.equal(missingOutcome.ok, true);
    assert.equal(missingOutcome.value, null);

    // Live prefix scan returns current properties rather than creation-only records.
    const page = await warp.nodes({ prefix: 'task:', limit: 10 }).get();
    assert.equal(page.items.length, 2);
    const found = page.items.find((item) => item.id === createdId);
    assert.deepEqual(found?.props, { title: 'Final contract' });

    // Unlink removes the edge while keeping both nodes alive.
    await owner.commit(Intent.unlink('task:review', 'depends-on', createdId));
    const incoming = await warp.node(createdId)
      .edges({ direction: 'in', label: 'depends-on' })
      .get();
    assert.deepEqual(incoming.items, []);
    assert.ok(first.after.toString().length > 0);
  } finally {
    await warp.close();
  }

  console.log('01-hello passed');
} finally {
  await rm(repo, { recursive: true, force: true });
}
