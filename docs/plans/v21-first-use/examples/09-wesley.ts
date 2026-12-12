// Phase 1 executable specification (isolated target v21.0.0 Wesley integration).
// Demonstrates structural admission of canonical versioned IntentDescriptor values
// emitted by a generated Wesley domain module, with zero instanceof coupling and
// complete isolation from core examples 00 through 08.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { Warp } from '@git-stunts/git-warp';
import type { IntentDescriptor } from '@git-stunts/git-warp';

/**
 * Representative output shape of a Wesley-generated domain SDK module.
 * Emits plain canonical versioned IntentDescriptor objects (schema: 'git-warp.intent/v1')
 * so generated code works across package copies and versions without instanceof checks.
 */
const tasksSdk = Object.freeze({
  intents: Object.freeze({
    registerTask(input: { readonly id: string; readonly title: string }): IntentDescriptor {
      return Object.freeze({
        schema: 'git-warp.intent/v1',
        kind: 'node.create',
        id: input.id,
        props: Object.freeze({ title: input.title, status: 'todo' }),
      });
    },
    assignOwner(input: { readonly id: string; readonly owner: string }): IntentDescriptor {
      return Object.freeze({
        schema: 'git-warp.intent/v1',
        kind: 'node.patch',
        id: input.id,
        props: Object.freeze({ owner: input.owner, status: 'active' }),
      });
    },
  }),
});

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

const repo = await mkdtemp(join(tmpdir(), 'git-warp-spec-09-'));

try {
  execFileSync('git', ['init', '-q'], { cwd: repo, env: GIT_ENV });
  const warp = await Warp.openLocal('tasks', { at: repo });

  try {
    // Plain canonical IntentDescriptor values enter the exact same admission pipeline as Intent.*
    const created = await warp.as('planner').commit(
      tasksSdk.intents.registerTask({ id: 'task:wesley', title: 'Generate contracts' }),
    );
    const assigned = await warp.as('james').commit(
      tasksSdk.intents.assignOwner({ id: 'task:wesley', owner: 'james' }),
    );

    const beforeAssign = await warp.at(assigned.before).node('task:wesley').get();
    const afterAssign = await warp.at(assigned.after).node('task:wesley').get();
    assert.equal(beforeAssign?.props.status, 'todo');
    assert.equal(afterAssign?.props.status, 'active');
    assert.equal(afterAssign?.props.owner, 'james');
    assert.equal(created.publicationStatus, 'published');
  } finally {
    await warp.close();
  }

  console.log('09-wesley passed');
} finally {
  await rm(repo, { recursive: true, force: true });
}
