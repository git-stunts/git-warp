// Phase 1 executable specification (target v21.0.0 speculative Strands).
// Exercises warp.fork(name, { from }), isolated speculative writes and reads,
// and draft.settle() returning mainline before/after transition coordinates.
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

const repo = await mkdtemp(join(tmpdir(), 'git-warp-spec-05-'));

try {
  execFileSync('git', ['init', '-q'], { cwd: repo, env: GIT_ENV });
  const warp = await Warp.openLocal('tasks', { at: repo });

  try {
    const baseline = await warp.as('planner').commit(
      Intent.putNode('plan:v1', { step: 'migrate', approved: false }),
    );

    // Fork a speculative Strand from the baseline coordinate.
    const draft = await warp.fork('experiment-1', { from: baseline.after });
    try {
      await draft.as('agent').commit(
        Intent.patchNode('plan:v1', { step: 'safe-rollout', approved: true }),
      );

      // The strand sees the speculative write while mainline remains untouched.
      const preview = await draft.node('plan:v1').get();
      const mainlineBefore = await warp.node('plan:v1').get();
      assert.equal(preview?.props.step, 'safe-rollout');
      assert.equal(preview?.props.approved, true);
      assert.equal(mainlineBefore?.props.step, 'migrate');
      assert.equal(mainlineBefore?.props.approved, false);

      // Settle speculative changes onto mainline with explicit before/after coordinates.
      const settled = await draft.settle();
      assert.equal(settled.publicationStatus, 'published');

      const mainlineAfter = await warp.at(settled.after).node('plan:v1').get();
      const mainlinePrior = await warp.at(settled.before).node('plan:v1').get();
      assert.equal(mainlinePrior?.props.step, 'migrate');
      assert.equal(mainlineAfter?.props.step, 'safe-rollout');
      assert.equal(mainlineAfter?.props.approved, true);
    } finally {
      await draft.close();
    }
  } finally {
    await warp.close();
  }

  console.log('05-strands passed');
} finally {
  await rm(repo, { recursive: true, force: true });
}
