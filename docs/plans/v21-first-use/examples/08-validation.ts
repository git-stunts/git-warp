// Phase 1 executable specification (target v21.0.0 zero-codegen TypeScript validation).
// Exercises .decode(schema) with a plain TypeScript runtime decoder (no Wesley or Rust).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { Intent, Warp, WarpObstructionError } from '@git-stunts/git-warp';

type TaskStatus = 'todo' | 'active' | 'done';

type TaskProps = {
  readonly title: string;
  readonly status: TaskStatus;
};

function isTaskStatus(value: unknown): value is TaskStatus {
  return value === 'todo' || value === 'active' || value === 'done';
}

const TaskSchema = {
  parse(input: Readonly<Record<string, unknown>>): TaskProps {
    const title = input.title;
    const status = input.status;
    if (typeof title !== 'string' || title.length === 0) {
      throw new Error('task.title must be a non-empty string');
    }
    if (!isTaskStatus(status)) {
      throw new Error('task.status must be todo, active, or done');
    }
    return Object.freeze({ title, status });
  },
};

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

const repo = await mkdtemp(join(tmpdir(), 'git-warp-spec-08-'));

try {
  execFileSync('git', ['init', '-q'], { cwd: repo, env: GIT_ENV });
  const warp = await Warp.openLocal('tasks', { at: repo });

  try {
    await warp.as('planner').commit([
      Intent.putNode('task:valid', { title: 'Ship v21', status: 'active' }),
      Intent.putNode('task:corrupt', { title: 'Bad status', status: 'not-a-status' }),
    ]);

    // Valid node decodes into statically typed TaskProps.
    const valid = await warp.node('task:valid').decode(TaskSchema).get();
    assert.ok(valid !== null);
    const status: TaskStatus = valid.props.status;
    assert.equal(status, 'active');
    assert.equal(valid.props.title, 'Ship v21');

    // Schema mismatch returns typed validation obstruction on .read() and throws on .get().
    const invalidOutcome = await warp.node('task:corrupt').decode(TaskSchema).read();
    assert.equal(invalidOutcome.ok, false);
    assert.equal(invalidOutcome.status, 'validation-failed');

    await assert.rejects(
      async () => await warp.node('task:corrupt').decode(TaskSchema).get(),
      (err: unknown) => err instanceof WarpObstructionError && err.receipt.status === 'validation-failed',
    );
  } finally {
    await warp.close();
  }

  console.log('08-validation passed');
} finally {
  await rm(repo, { recursive: true, force: true });
}
