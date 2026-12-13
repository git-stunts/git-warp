// Phase 1 executable specification (target v21.0.0 Plurality inspection).
// Exercises RegisterPlurality and LifecyclePlurality using canonical vocabulary:
// task.hasPlurality, node.prop(k).plurality(), and node.plurality().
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

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: GIT_ENV,
  }).trim();
}

const root = await mkdtemp(join(tmpdir(), 'git-warp-spec-03-'));
const hub = join(root, 'hub.git');
const cloneA = join(root, 'clone-a');
const cloneB = join(root, 'clone-b');
const refspec = '+refs/warp/tasks/writers/*:refs/warp/tasks/writers/*';

try {
  git(root, ['init', '--bare', '-q', hub]);
  git(root, ['clone', '-q', hub, cloneA]);
  git(root, ['clone', '-q', hub, cloneB]);

  // Seed shared baseline on cloneA and sync to cloneB.
  const seed = await Warp.openLocal('tasks', { at: cloneA });
  try {
    await seed.as('planner').commit([
      Intent.putNode('task:api', { title: 'Ship v21', status: 'active' }),
      Intent.putNode('task:legacy', { title: 'Retire v19', status: 'active' }),
    ]);
  } finally {
    await seed.close();
  }
  git(cloneA, ['push', '-q', 'origin', refspec]);
  git(cloneB, ['fetch', '-q', 'origin', refspec]);

  // Divergent offline writes: register race on task:api, lifecycle race on task:legacy.
  const warpA = await Warp.openLocal('tasks', { at: cloneA });
  const warpB = await Warp.openLocal('tasks', { at: cloneB });
  try {
    await warpA.as('alice').commit([
      Intent.patchNode('task:api', { status: 'shipped' }),
      Intent.removeNode('task:legacy'),
    ]);
    await warpB.as('bob').commit([
      Intent.patchNode('task:api', { status: 'blocked' }),
      Intent.patchNode('task:legacy', { status: 'still-needed' }),
    ]);
  } finally {
    await warpA.close();
    await warpB.close();
  }

  git(cloneA, ['push', '-q', 'origin', refspec]);
  git(cloneB, ['push', '-q', 'origin', refspec]);
  git(cloneA, ['fetch', '-q', 'origin', refspec]);
  git(cloneB, ['fetch', '-q', 'origin', refspec]);

  const checkA = await Warp.openLocal('tasks', { at: cloneA });
  const checkB = await Warp.openLocal('tasks', { at: cloneB });
  try {
    const apiA = await checkA.node('task:api').get();
    const apiB = await checkB.node('task:api').get();
    assert.ok(apiA !== null && apiB !== null);

    // Deterministic winner converges identically on both clones, with O(1) hasPlurality flag.
    assert.equal(apiA.props.status, apiB.props.status);
    assert.equal(apiA.hasPlurality, true);

    // Property-level RegisterPlurality preserves winner, siblings, overflow, and causality.
    const statusRace = await checkA.node('task:api').prop('status').plurality().get();
    assert.ok(statusRace !== null);
    assert.equal(statusRace.kind, 'register');
    assert.equal(statusRace.key, 'status');
    const seenValues = [statusRace.winner.value, ...statusRace.siblings.map((s) => s.value)].sort();
    assert.deepEqual(seenValues, ['blocked', 'shipped']);
    assert.equal(typeof statusRace.overflow, 'number');
    assert.ok(statusRace.causality === 'observed' || statusRace.causality === 'underdetermined');

    // Node-level plurality page reports LifecyclePlurality alongside independent pagination cursor.
    const legacyRaces = await checkA.node('task:legacy').plurality().get();
    assert.equal(legacyRaces.next, null);
    const lifecycle = legacyRaces.items.find((entry) => entry.kind === 'lifecycle');
    assert.ok(lifecycle !== undefined);
    assert.ok(lifecycle.removedBy.length >= 1);
    assert.ok(lifecycle.editedBy.length >= 1);
    assert.equal(typeof lifecycle.overflow, 'number');
  } finally {
    await checkA.close();
    await checkB.close();
  }

  console.log('03-plurality passed');
} finally {
  await rm(root, { recursive: true, force: true });
}
