import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../advanced.ts';
import {
  BudgetExhaustedObservationReceipt,
  CompletedObservationReceipt,
  GitStorage,
  ObserverIdentity,
  Optic,
  OpticReading,
  Purpose,
  RetainedWriteReceipt,
  Warp,
} from '../../../index.ts';
import WarpError from '../../../src/domain/errors/WarpError.ts';
import { openDefaultGitPlumbing } from '../../../src/infrastructure/adapters/GitPlumbingRuntimeAdapter.ts';
import GitTimelineHistoryAdapter from '../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';

const READER = ObserverIdentity.of('person', 'local');
const DISPLAY = Purpose.of('tasks', 'display', 1);

const CLEAN_GIT_ENV_KEYS = [
  'HOME',
  'XDG_CONFIG_HOME',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_AUTHOR_NAME',
  'GIT_AUTHOR_EMAIL',
  'GIT_COMMITTER_NAME',
  'GIT_COMMITTER_EMAIL',
  'EMAIL',
] as const;

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map(async (dir) => await rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  directories.push(dir);
  return dir;
}

function cleanGitEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const key of CLEAN_GIT_ENV_KEYS) {
    delete env[key];
  }
  env['GIT_CONFIG_GLOBAL'] = '/dev/null';
  env['GIT_CONFIG_NOSYSTEM'] = '1';
  return env;
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    env: cleanGitEnv(),
  }).trim();
}

async function withUnsetIdentityEnv<T>(run: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const key of CLEAN_GIT_ENV_KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  process.env['GIT_CONFIG_GLOBAL'] = '/dev/null';
  process.env['GIT_CONFIG_NOSYSTEM'] = '1';
  try {
    return await run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

function assertHeadUnborn(repo: string): void {
  expect(() => git(repo, ['rev-parse', '--verify', 'HEAD'])).toThrow();
}

function activeProcessWraps(): number {
  return process.getActiveResourcesInfo().filter((resource) => resource === 'ProcessWrap').length;
}

/** Drains libuv's close-callbacks phase (which runs after the first `setImmediate` check turn). */
async function drainCloseCallbacks(): Promise<void> {
  await setImmediate();
  await setImmediate();
}

describe('Warp.openLocal integration (#1454)', () => {
  it('opens a fresh unborn-HEAD repo with no Git identity, writes, reads, leaves worktree clean, and closes', async () => {
    const repo = await makeTempDir('warp-open-local-fresh-');
    git(repo, ['init', '--quiet']);

    await withUnsetIdentityEnv(async () => {
      const warp = await Warp.openLocal('tasks', { at: repo });
      try {
        const receipt = await warp.as('alice').execute(
          intent.entity.add({ subject: 'task:1', properties: { title: 'Ship openLocal' } }),
        );
        expect(receipt).toBeInstanceOf(RetainedWriteReceipt);

        const observation = await Optic(warp.forObserver(READER))
          .forPurpose(DISPLAY)
          .node('task:1')
          .prop('title')
          .read();
        const readings = await Array.fromAsync(observation);
        expect(await observation.receipt).toBeInstanceOf(CompletedObservationReceipt);
        expect(readings).toHaveLength(1);
        expect(readings[0]).toBeInstanceOf(OpticReading);
        if (readings[0] instanceof OpticReading) {
          expect(readings[0].value).toBe('Ship openLocal');
        }
      } finally {
        await warp.close();
      }
    });

    assertHeadUnborn(repo);
    expect(git(repo, ['status', '--porcelain'])).toBe('');
    const replicaId = (await readFile(join(repo, '.git', 'warp', 'replica-id'), 'utf8')).trim();
    expect(replicaId).toMatch(/^[0-9a-f]{32}$/u);
    expect(git(repo, ['rev-parse', '--verify', `refs/warp/tasks/writers/alice--${replicaId}`])).toMatch(/^[0-9a-f]{40,64}$/u);

    // Direct plumbing commit-tree through GitTimelineHistoryAdapter also succeeds with fallback identity.
    const commitSha = await withUnsetIdentityEnv(async () => {
      const history = new GitTimelineHistoryAdapter({ plumbing: await openDefaultGitPlumbing(repo) });
      try {
        return await history.commitNode({ message: 'fallback-identity-check' });
      } finally {
        await history.close();
      }
    });
    expect(git(repo, ['show', '-s', '--format=%an <%ae>|%cn <%ce>', commitSha]))
      .toBe('git-warp <warp@git-warp.local>|git-warp <warp@git-warp.local>');

    const configText = await readFile(join(repo, '.git', 'config'), 'utf8');
    expect(configText).not.toContain('git-warp');
    expect(configText).not.toContain('warp@git-warp.local');
  });

  it('preserves configured Git user.name and user.email without overriding them', async () => {
    const repo = await makeTempDir('warp-open-local-configured-');
    git(repo, ['init', '--quiet']);
    git(repo, ['config', 'user.name', 'Ada Lovelace']);
    git(repo, ['config', 'user.email', 'ada@example.test']);

    const commitSha = await withUnsetIdentityEnv(async () => {
      const warp = await Warp.openLocal('tasks', { at: repo });
      try {
        const receipt = await warp.as('ada').execute(intent.node.add({ subject: 'note:1' }));
        expect(receipt).toBeInstanceOf(RetainedWriteReceipt);
      } finally {
        await warp[Symbol.asyncDispose]();
      }

      const history = new GitTimelineHistoryAdapter({ plumbing: await openDefaultGitPlumbing(repo) });
      try {
        return await history.commitNode({ message: 'configured-identity-check' });
      } finally {
        await history.close();
      }
    });

    expect(git(repo, ['config', '--get', 'user.name'])).toBe('Ada Lovelace');
    expect(git(repo, ['config', '--get', 'user.email'])).toBe('ada@example.test');
    expect(git(repo, ['show', '-s', '--format=%an <%ae>|%cn <%ce>', commitSha]))
      .toBe('Ada Lovelace <ada@example.test>|Ada Lovelace <ada@example.test>');

    const roleRepo = await makeTempDir('warp-open-local-role-identity-');
    git(roleRepo, ['init', '--quiet']);
    git(roleRepo, ['config', 'author.name', 'Grace Hopper']);
    git(roleRepo, ['config', 'author.email', 'grace@example.test']);
    git(roleRepo, ['config', 'committer.name', 'Margaret Hamilton']);
    git(roleRepo, ['config', 'committer.email', 'margaret@example.test']);

    const roleCommitSha = await withUnsetIdentityEnv(async () => {
      const history = new GitTimelineHistoryAdapter({ plumbing: await openDefaultGitPlumbing(roleRepo) });
      try {
        return await history.commitNode({ message: 'role-identity-check' });
      } finally {
        await history.close();
      }
    });
    expect(git(roleRepo, ['show', '-s', '--format=%an <%ae>|%cn <%ce>', roleCommitSha]))
      .toBe('Grace Hopper <grace@example.test>|Margaret Hamilton <margaret@example.test>');
  });

  it('supports a nested subdirectory inside a Git repository and a bare repository', async () => {
    const repo = await makeTempDir('warp-open-local-nested-');
    git(repo, ['init', '--quiet']);
    const nested = join(repo, 'packages', 'app', 'src');
    await mkdir(nested, { recursive: true });

    await withUnsetIdentityEnv(async () => {
      const nestedWarp = await Warp.openLocal('tasks', { at: nested });
      try {
        expect(
          await nestedWarp.as('alice').execute(
            intent.entity.add({ subject: 'task:nested', properties: { status: 'open' } }),
          ),
        ).toBeInstanceOf(RetainedWriteReceipt);
      } finally {
        await nestedWarp.close();
      }
    });

    assertHeadUnborn(repo);
    expect(git(repo, ['status', '--porcelain'])).toBe('');

    const bare = await makeTempDir('warp-open-local-bare-');
    git(bare, ['init', '--bare', '--quiet']);

    await withUnsetIdentityEnv(async () => {
      const bareWarp = await Warp.openLocal('tasks', { at: GitStorage.at(bare) });
      try {
        expect(
          await bareWarp.as('alice').execute(
            intent.entity.add({ subject: 'task:bare', properties: { status: 'ok' } }),
          ),
        ).toBeInstanceOf(RetainedWriteReceipt);
        const observation = await Optic(bareWarp.forObserver(READER))
          .forPurpose(DISPLAY)
          .node('task:bare')
          .prop('status')
          .read();
        const readings = await Array.fromAsync(observation);
        expect(readings[0]).toBeInstanceOf(OpticReading);
        if (readings[0] instanceof OpticReading) {
          expect(readings[0].value).toBe('ok');
        }
      } finally {
        await bareWarp.close();
      }
    });
  });

  it('enforces configured retention and readBudget bounds in real Git', async () => {
    const repo = await makeTempDir('warp-open-local-bounds-');
    git(repo, ['init', '--quiet']);

    await withUnsetIdentityEnv(async () => {
      const warp = await Warp.openLocal('tasks', {
        at: repo,
        retention: { maxTransitions: 2 },
        readBudget: { records: 4, bytes: 16, work: 16 },
      });
      try {
        const writer = warp.as('alice');
        expect(await writer.execute(
          intent.entity.add({ subject: 'task:1', properties: { payload: 'x'.repeat(64) } }),
        )).toBeInstanceOf(RetainedWriteReceipt);
        expect(await writer.execute(intent.node.add({ subject: 'task:2' }))).toBeInstanceOf(RetainedWriteReceipt);
        expect(await writer.execute(intent.node.add({ subject: 'task:3' }))).toBeInstanceOf(RetainedWriteReceipt);

        const retainedAttempts = await writer.attempts();
        expect(Array.isArray(retainedAttempts)).toBe(true);
        if (Array.isArray(retainedAttempts)) {
          expect(retainedAttempts).toHaveLength(2);
        }

        const observation = await Optic(warp.forObserver(READER))
          .forPurpose(DISPLAY)
          .node('task:1')
          .prop('payload')
          .read();
        await Array.fromAsync(observation);
        expect(await observation.receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
      } finally {
        await warp.close();
      }
    });
  });

  it('rejects a directory outside any Git repository with a typed WarpError', async () => {
    const nonGit = await makeTempDir('warp-open-local-non-git-');
    await expect(Warp.openLocal('tasks', { at: nonGit })).rejects.toBeInstanceOf(WarpError);
  });

  it('opens and closes 50 local handles sequentially without leaking child processes', async () => {
    const baseline = activeProcessWraps();
    const probe = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    try {
      expect(activeProcessWraps()).toBe(baseline + 1);
    } finally {
      const closed = once(probe, 'close');
      probe.kill('SIGKILL');
      await closed;
      await drainCloseCallbacks();
    }
    expect(activeProcessWraps()).toBe(baseline);

    const repo = await makeTempDir('warp-open-local-stress-');
    git(repo, ['init', '--quiet']);

    await withUnsetIdentityEnv(async () => {
      const seed = await Warp.openLocal('tasks', { at: repo });
      try {
        expect(await seed.as('alice').execute(intent.node.add({ subject: 'task:seed' })))
          .toBeInstanceOf(RetainedWriteReceipt);
      } finally {
        await seed.close();
      }

      for (let i = 0; i < 50; i += 1) {
        const handle = await Warp.openLocal('tasks', { at: repo });
        try {
          const observation = await Optic(handle.forObserver(READER))
            .forPurpose(DISPLAY)
            .node('task:seed')
            .read();
          await Array.fromAsync(observation);
          expect(await observation.receipt).toBeInstanceOf(CompletedObservationReceipt);
        } finally {
          await handle.close();
        }
      }
    });

    await drainCloseCallbacks();
    expect(activeProcessWraps()).toBe(baseline);
  }, 60_000);
});
