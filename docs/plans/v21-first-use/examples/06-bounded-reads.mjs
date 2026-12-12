// Phase 1 executable specification (target v21.0.0 bounded reads).
// Exercises .select() projection, cursor pagination (limit + after), and
// explicit 'budget-exhausted' obstruction under a tight ReadBudget.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { Warp, Intent, WarpObstructionError } from '@git-stunts/git-warp';

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

const repo = await mkdtemp(join(tmpdir(), 'git-warp-spec-06-'));

try {
  execFileSync('git', ['init', '-q'], { cwd: repo, env: GIT_ENV });

  const writerWarp = await Warp.openLocal('tasks', { at: repo });
  try {
    await writerWarp.as('planner').commit([
      Intent.putNode('task:1', { title: 'One', status: 'todo', payload: 'x'.repeat(256) }),
      Intent.putNode('task:2', { title: 'Two', status: 'todo', payload: 'x'.repeat(256) }),
      Intent.putNode('task:3', { title: 'Three', status: 'active', payload: 'x'.repeat(256) }),
      Intent.putNode('task:4', { title: 'Four', status: 'active', payload: 'x'.repeat(256) }),
      Intent.putNode('task:5', { title: 'Five', status: 'done', payload: 'x'.repeat(256) }),
    ]);

    // Projection reads only the requested keys instead of returning the large payload.
    const projected = await writerWarp.node('task:1').select('title', 'status').get();
    assert.deepEqual(projected?.props, { title: 'One', status: 'todo' });

    // Cursor pagination walks all 5 nodes in bounded pages of size 2.
    const seen = [];
    let cursor = null;
    for (;;) {
      const page = await writerWarp.nodes({ prefix: 'task:', limit: 2, after: cursor }).get();
      for (const item of page.items) {
        seen.push(item.id);
      }
      if (page.next === null) {
        break;
      }
      cursor = page.next;
    }
    assert.deepEqual(seen.sort(), ['task:1', 'task:2', 'task:3', 'task:4', 'task:5']);
  } finally {
    await writerWarp.close();
  }

  // Reopen with a tight ReadBudget that fits projected fields but refuses the full 256-byte payload.
  const tightWarp = await Warp.openLocal('tasks', {
    at: repo,
    readBudget: { records: 4, bytes: 96, work: 64 },
  });
  try {
    const projectedOk = await tightWarp.node('task:1').select('title', 'status').get();
    assert.deepEqual(projectedOk?.props, { title: 'One', status: 'todo' });

    const obstructed = await tightWarp.node('task:1').read();
    assert.equal(obstructed.ok, false);
    assert.equal(obstructed.status, 'budget-exhausted');

    await assert.rejects(
      async () => await tightWarp.node('task:1').get(),
      (err) => err instanceof WarpObstructionError && err.receipt.status === 'budget-exhausted',
    );
  } finally {
    await tightWarp.close();
  }

  console.log('06-bounded-reads passed');
} finally {
  await rm(repo, { recursive: true, force: true });
}
