// Phase 1 executable specification (target v21.0.0 historical reads and retention).
// Exercises before/after transition chains, Coordinate.parse(), warp.pin()/unpin(),
// FIFO ring eviction ('unavailable-coordinate', never null), and git gc survival.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { Warp, Intent, WarpObstructionError } from '@git-stunts/git-warp';
import { Coordinate } from '@git-stunts/git-warp/advanced';

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

const repo = await mkdtemp(join(tmpdir(), 'git-warp-spec-04-'));

try {
  execFileSync('git', ['init', '-q'], { cwd: repo, env: GIT_ENV });

  // Configure a small unpinned retention ring (4 transitions) to exercise FIFO eviction deterministically.
  const warp = await Warp.openLocal('tasks', {
    at: repo,
    retention: { maxTransitions: 4 },
  });

  try {
    const writer = warp.as('alice');
    const c1 = await writer.commit(Intent.putNode('task:api', { rev: 1 }));
    const c2 = await writer.commit(Intent.patchNode('task:api', { rev: 2 }));

    // Coordinate text round-trips cleanly through Coordinate.parse().
    const savedText = c1.after.toString();
    const parsedC1 = Coordinate.parse(savedText);
    assert.equal(parsedC1.toString(), savedText);

    // Pin c1.after so it survives FIFO ring eviction and git gc --prune=now.
    await warp.pin(parsedC1, { name: 'before-cutover' });

    // Advance past the 4-transition unpinned ring so unpinned c2.after evicts FIFO.
    for (let rev = 3; rev <= 8; rev += 1) {
      await writer.commit(Intent.patchNode('task:api', { rev }));
    }

    execFileSync('git', ['gc', '--prune=now', '-q'], { cwd: repo, env: GIT_ENV });

    // Pinned coordinate survives ring turnover and GC.
    const pinnedSnap = await warp.at(parsedC1).node('task:api').get();
    assert.equal(pinnedSnap?.props.rev, 1);

    // Evicted unpinned coordinate produces explicit obstruction — never null.
    const evictedRead = await warp.at(c2.after).node('task:api').read();
    assert.equal(evictedRead.ok, false);
    assert.equal(evictedRead.status, 'unavailable-coordinate');

    await assert.rejects(
      async () => await warp.at(c2.after).node('task:api').get(),
      (err) => err instanceof WarpObstructionError && err.receipt.status === 'unavailable-coordinate',
    );

    // Release explicit pin cleanly.
    await warp.unpin('before-cutover');
  } finally {
    await warp.close();
  }

  console.log('04-time-travel passed');
} finally {
  await rm(repo, { recursive: true, force: true });
}
