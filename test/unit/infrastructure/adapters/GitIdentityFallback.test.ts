import { describe, expect, it, vi } from 'vitest';
import {
  attachGitIdentityFallback,
  FALLBACK_GIT_EMAIL,
  FALLBACK_GIT_NAME,
  resolveCommitIdentityEnv,
} from '../../../../src/infrastructure/adapters/GitIdentityFallback.ts';
import type {
  CollectableStream,
  GitPlumbing,
  GitPlumbingExecuteOptions,
  GitPlumbingStreamOptions,
} from '../../../../src/infrastructure/adapters/gitErrorClassification.ts';

const IDENTITY_ENV_KEYS = [
  'GIT_AUTHOR_NAME',
  'GIT_AUTHOR_EMAIL',
  'GIT_COMMITTER_NAME',
  'GIT_COMMITTER_EMAIL',
] as const;

/** What plumbing rejects with when Git exits with `code`, or ends without one. */
function gitFailure(code: number | null, stderr = ''): Error {
  return Object.assign(new Error(`Git command failed with code ${String(code)}`), { details: { code, stderr } });
}

function emptyStream(): CollectableStream {
  return {
    collect: async () => await Promise.resolve(''),
    [Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
      return {
        next: async () => await Promise.resolve({ done: true, value: undefined }),
      };
    },
  };
}

async function withoutProcessIdentityEnv<T>(run: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const key of IDENTITY_ENV_KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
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

describe('GitIdentityFallback (#1454)', () => {
  it('overrides whitespace-only callerEnv identity entries with deterministic fallbacks', async () => {
    const readConfig = vi.fn(async (_key: string): Promise<string | null> => await Promise.resolve(null));

    const env = await resolveCommitIdentityEnv(
      readConfig,
      {
        GIT_AUTHOR_NAME: '  ',
        GIT_COMMITTER_EMAIL: '',
        GIT_AUTHOR_EMAIL: 'caller@example.test',
      },
      {},
    );

    expect(env).toEqual({
      GIT_AUTHOR_NAME: FALLBACK_GIT_NAME,
      GIT_COMMITTER_NAME: FALLBACK_GIT_NAME,
      GIT_AUTHOR_EMAIL: 'caller@example.test',
      GIT_COMMITTER_EMAIL: FALLBACK_GIT_EMAIL,
    });
    // user.name is queried once even though both author and committer name fall back.
    expect(readConfig.mock.calls.filter(([key]) => key === 'user.name')).toHaveLength(1);
  });

  it('preserves role-specific author.* and committer.* Git config without overriding them', async () => {
    const configValues = new Map<string, string>([
      ['author.name', 'Role Author'],
      ['committer.email', 'committer-role@example.test'],
    ]);
    const readConfig = vi.fn(async (key: string): Promise<string | null> => (
      await Promise.resolve(configValues.get(key) ?? null)
    ));

    const env = await resolveCommitIdentityEnv(readConfig, undefined, {});

    expect(env).toEqual({
      GIT_COMMITTER_NAME: FALLBACK_GIT_NAME,
      GIT_AUTHOR_EMAIL: FALLBACK_GIT_EMAIL,
    });
    expect(readConfig).toHaveBeenCalledWith('author.name');
    expect(readConfig).toHaveBeenCalledWith('committer.name');
    expect(readConfig).toHaveBeenCalledWith('author.email');
    expect(readConfig).toHaveBeenCalledWith('committer.email');
  });

  it('returns callerEnv unchanged when all four role-specific config keys are present', async () => {
    const configValues = new Map<string, string>([
      ['author.name', 'Role Author'],
      ['committer.name', 'Role Committer'],
      ['author.email', 'author@example.test'],
      ['committer.email', 'committer@example.test'],
    ]);
    const readConfig = vi.fn(async (key: string): Promise<string | null> => (
      await Promise.resolve(configValues.get(key) ?? null)
    ));

    const env = await resolveCommitIdentityEnv(readConfig, undefined, {});

    expect(env).toBeUndefined();
    expect(readConfig).not.toHaveBeenCalledWith('user.name');
    expect(readConfig).not.toHaveBeenCalledWith('user.email');
  });

  it.each<[string, Error]>([
    ['ended without an exit code', gitFailure(null)],
    ['ended with a fatal exit', gitFailure(128, 'fatal: bad config line 3 in file .git/config\n')],
    ['failed for another reason', new Error('spawn failed')],
  ])('commits nothing when the Git config read %s, and names the read (#1645, #1656)', async (_name, failure) => {
    const { message } = failure;
    await withoutProcessIdentityEnv(async () => {
      const executeStream = vi.fn(async (_options: GitPlumbingStreamOptions) => await Promise.resolve(emptyStream()));
      const plumbing = attachGitIdentityFallback({
        emptyTree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
        execute: vi.fn().mockRejectedValue(failure),
        executeStream,
      });

      await expect(plumbing.executeStream({ args: ['commit-tree', plumbing.emptyTree] })).rejects.toBe(failure);
      expect(failure.message).toContain(`Could not read the Git identity (git config --get author.name). ${message}`);
      expect(executeStream).not.toHaveBeenCalled();
    });
  });

  it('reads Git config on commit-tree and injects fallback only for missing keys', async () => {
    await withoutProcessIdentityEnv(async () => {
      const execute = vi.fn(async (options: GitPlumbingExecuteOptions): Promise<string> => {
        if (options.args[2] === 'user.name') {
          return await Promise.resolve('  Alice  \n');
        }
        return await Promise.reject(gitFailure(1));
      });
      const executeStream = vi.fn(async (_options: GitPlumbingStreamOptions) => await Promise.resolve(emptyStream()));
      const plumbing: GitPlumbing = {
        emptyTree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
        execute,
        executeStream,
      };

      attachGitIdentityFallback(plumbing);

      const nonCommit: GitPlumbingStreamOptions = { args: ['rev-parse', 'HEAD'] };
      await plumbing.executeStream(nonCommit);
      expect(execute).not.toHaveBeenCalled();
      expect(executeStream).toHaveBeenLastCalledWith(nonCommit);

      await plumbing.executeStream({ args: ['commit-tree', plumbing.emptyTree] });
      expect(execute).toHaveBeenCalledWith({ args: ['config', '--get', 'user.name'] });
      expect(execute).toHaveBeenCalledWith({ args: ['config', '--get', 'user.email'] });
      expect(executeStream).toHaveBeenLastCalledWith({
        args: ['commit-tree', plumbing.emptyTree],
        env: {
          GIT_AUTHOR_EMAIL: FALLBACK_GIT_EMAIL,
          GIT_COMMITTER_EMAIL: FALLBACK_GIT_EMAIL,
        },
      });

      execute.mockImplementation(async (options: GitPlumbingExecuteOptions): Promise<string> => {
        if (options.args[2] === 'user.name') {
          return await Promise.resolve('Alice\n');
        }
        if (options.args[2] === 'user.email') {
          return await Promise.resolve('alice@example.test\n');
        }
        return await Promise.reject(gitFailure(1));
      });
      const configuredCommit: GitPlumbingStreamOptions = { args: ['commit-tree', plumbing.emptyTree] };
      await plumbing.executeStream(configuredCommit);
      expect(executeStream).toHaveBeenLastCalledWith(configuredCommit);
    });
  });
});
