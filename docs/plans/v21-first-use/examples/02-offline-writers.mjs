// Phase 1 executable specification (target v21.0.0 offline multi-clone sync).
// Proves two independent clones and a linked worktree calling warp.as('james')
// receive distinct persistent Git-safe replica writer refs and converge cleanly.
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
  GIT_AUTHOR_NAME: 'Spec Runner',
  GIT_AUTHOR_EMAIL: 'spec@example.invalid',
  GIT_COMMITTER_NAME: 'Spec Runner',
  GIT_COMMITTER_EMAIL: 'spec@example.invalid',
};

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: GIT_ENV,
  }).trim();
}

const root = await mkdtemp(join(tmpdir(), 'git-warp-spec-02-'));
const hub = join(root, 'hub.git');
const cloneA = join(root, 'clone-a');
const cloneB = join(root, 'clone-b');
const worktreeA = join(root, 'worktree-a');

try {
  git(root, ['init', '--bare', '-q', hub]);
  git(root, ['clone', '-q', hub, cloneA]);
  git(cloneA, ['commit', '-q', '--allow-empty', '-m', 'seed branch for worktree']);
  git(cloneA, ['push', '-q', 'origin', 'HEAD']);
  git(root, ['clone', '-q', hub, cloneB]);
  git(cloneA, ['worktree', 'add', '-q', '-b', 'wt-branch', worktreeA]);

  // All three locations write offline as the same actor 'james'.
  const warpA = await Warp.openLocal('tasks', { at: cloneA });
  const warpB = await Warp.openLocal('tasks', { at: cloneB });
  const warpWT = await Warp.openLocal('tasks', { at: worktreeA });

  try {
    await warpA.as('james').commit(Intent.putNode('task:from-a', { title: 'Laptop A' }));
    await warpB.as('james').commit(Intent.putNode('task:from-b', { title: 'Desktop B' }));
    await warpWT.as('james').commit(Intent.putNode('task:from-wt', { title: 'Linked worktree' }));
  } finally {
    await warpA.close();
    await warpB.close();
    await warpWT.close();
  }

  // Exchange WARP writer refs via explicit Git refspecs (default push/fetch ignores refs/warp/*).
  const refspec = '+refs/warp/tasks/writers/*:refs/warp/tasks/writers/*';
  git(cloneA, ['push', '-q', 'origin', refspec]);
  git(cloneB, ['push', '-q', 'origin', refspec]);
  git(cloneA, ['fetch', '-q', 'origin', refspec]);
  git(cloneB, ['fetch', '-q', 'origin', refspec]);

  // Distinct persistent replica refs exist for cloneA, cloneB, and linked worktreeA.
  const refsA = git(cloneA, ['for-each-ref', '--format=%(refname)', 'refs/warp/tasks/writers/'])
    .split('\n')
    .filter((line) => line.length > 0);
  assert.equal(refsA.length, 3);
  for (const ref of refsA) {
    assert.ok(!ref.includes('~'), `forbidden tilde in ref: ${ref}`);
    git(cloneA, ['check-ref-format', ref]);
  }

  // Both clones converge to the exact same task set.
  const verifyA = await Warp.openLocal('tasks', { at: cloneA });
  const verifyB = await Warp.openLocal('tasks', { at: cloneB });
  try {
    const listA = (await verifyA.nodes({ prefix: 'task:', limit: 20 }).get())
      .items.map((node) => [node.id, node.props.title]).sort();
    const listB = (await verifyB.nodes({ prefix: 'task:', limit: 20 }).get())
      .items.map((node) => [node.id, node.props.title]).sort();
    assert.deepEqual(listA, [
      ['task:from-a', 'Laptop A'],
      ['task:from-b', 'Desktop B'],
      ['task:from-wt', 'Linked worktree'],
    ]);
    assert.deepEqual(listA, listB);
  } finally {
    await verifyA.close();
    await verifyB.close();
  }

  console.log('02-offline-writers passed');
} finally {
  await rm(root, { recursive: true, force: true });
}
