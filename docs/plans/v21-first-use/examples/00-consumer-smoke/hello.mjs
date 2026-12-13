// Phase 1 executable specification (target v21.0.0 consumer acceptance test).
// Runs in a fresh packed-tarball directory with unborn HEAD and no global Git config.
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

function git(repo, args) {
  return execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: GIT_ENV,
  }).trim();
}

const repo = await mkdtemp(join(tmpdir(), 'git-warp-smoke-00-'));

try {
  git(repo, ['init', '-q']);

  const warp = await Warp.openLocal('tasks', { at: repo });

  // The planner creates two tasks and a dependency.
  const planned = await warp.as('planner').commit([
    Intent.putNode('task:api', { title: 'Design API', status: 'todo' }),
    Intent.putNode('task:docs', { title: 'Write docs', status: 'todo' }),
    Intent.link('task:docs', 'depends-on', 'task:api'),
  ]);

  // A different writer picks up the work.
  await warp.as('james').commit(
    Intent.patchNode('task:api', { status: 'active' }),
  );

  // Read the present.
  const now = await warp.node('task:api').get();
  assert.ok(now !== null);
  assert.equal(now.props.status, 'active');

  // Read the past at the cut produced by the planner's commit.
  const then = await warp.at(planned.after).node('task:api').get();
  assert.ok(then !== null);
  assert.equal(then.props.status, 'todo');

  // Find everything waiting on the API.
  const dependents = await warp.node('task:api')
    .edges({ direction: 'in', label: 'depends-on' })
    .get();
  assert.deepEqual(dependents.items.map((edge) => edge.from), ['task:docs']);

  await warp.close();

  // Verify Git-safe replica writer refs exist and HEAD/index/worktree remain untouched.
  const writerRefs = git(repo, ['for-each-ref', '--format=%(refname)', 'refs/warp/tasks/writers/'])
    .split('\n')
    .filter((line) => line.length > 0);
  assert.equal(writerRefs.length, 2);
  for (const ref of writerRefs) {
    assert.ok(!ref.includes('~'), `writer ref must not contain ~: ${ref}`);
    git(repo, ['check-ref-format', ref]);
  }
  assert.equal(git(repo, ['status', '--porcelain']), '');
  assert.throws(() => git(repo, ['rev-parse', '--verify', 'HEAD']));

  console.log('00-consumer-smoke passed');
} finally {
  await rm(repo, { recursive: true, force: true });
}
