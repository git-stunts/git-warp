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
    const emptyConfig = async (): Promise<string | null> => null;

    const env = await resolveCommitIdentityEnv(
      emptyConfig,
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
  });

  it('reads Git config on commit-tree and injects fallback only for missing keys', async () => {
    await withoutProcessIdentityEnv(async () => {
      const execute = vi.fn(async (options: GitPlumbingExecuteOptions): Promise<string> => {
        if (options.args[2] === 'user.name') {
          return await Promise.resolve('  Alice  \n');
        }
        return await Promise.reject(new Error('exit 1'));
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

      execute.mockImplementation(async (options: GitPlumbingExecuteOptions): Promise<string> => (
        options.args[2] === 'user.name'
          ? await Promise.resolve('Alice\n')
          : await Promise.resolve('alice@example.test\n')
      ));
      const configuredCommit: GitPlumbingStreamOptions = { args: ['commit-tree', plumbing.emptyTree] };
      await plumbing.executeStream(configuredCommit);
      expect(executeStream).toHaveBeenLastCalledWith(configuredCommit);
    });
  });
});
