import { homedir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GitPlumbing } from '../../../../src/infrastructure/adapters/gitErrorClassification.ts';
import { openDefaultGitPlumbing } from '../../../../src/infrastructure/adapters/GitPlumbingRuntimeAdapter.ts';
import PlumbingHookPathAdapter from '../../../../src/infrastructure/adapters/PlumbingHookPathAdapter.ts';
import { disposeWarpFixtures, git, repository } from '../../../helpers/WarpWriteFixture.ts';

afterEach(disposeWarpFixtures);

async function hooksDirOf(repo: string): Promise<string> {
  return await new PlumbingHookPathAdapter({ plumbing: await openDefaultGitPlumbing(repo), path }).resolveHooksDir(repo);
}

describe('PlumbingHookPathAdapter on real Git', () => {
  it('gives the hooks of the Git directory when core.hooksPath is not set', async () => {
    const repo = await repository();

    expect(await hooksDirOf(repo)).toBe(path.join(repo, '.git', 'hooks'));
  });

  it.each([
    ['an absolute path', '/custom/hooks', () => '/custom/hooks'],
    ['the root of the repository (#1656)', './', (repo: string) => repo],
    ['the root of the file system (#1656)', '/', () => '/'],
    ['a space at its end (#1656)', 'team hooks ', (repo: string) => path.join(repo, 'team hooks ')],
    ['a space at its start', ' team hooks', (repo: string) => path.join(repo, ' team hooks')],
    ['only a space', ' ', (repo: string) => path.join(repo, ' ')],
    ['a path in the repository', 'team-hooks', (repo: string) => path.join(repo, 'team-hooks')],
    ['a path in the home directory (#1656)', '~/team-hooks', () => path.join(homedir(), 'team-hooks')],
  ])('follows core.hooksPath with %s', async (_name, configured, expected) => {
    const repo = await repository();
    git(repo, ['config', 'core.hooksPath', configured]);

    expect(await hooksDirOf(repo)).toBe(expected(repo));
  });

  it('rejects an empty core.hooksPath, for which Git names no directory (#1656)', async () => {
    const repo = await repository();
    git(repo, ['config', 'core.hooksPath', '']);

    await expect(hooksDirOf(repo)).rejects.toMatchObject({ code: 'E_ADAPTER_VALIDATION' });
  });

  it('gives the shared hooks of a linked worktree, where Git runs them (#1656)', async () => {
    const repo = await repository();
    git(repo, ['commit', '--quiet', '--allow-empty', '-m', 'first']);
    const linked = path.join(repo, 'linked');
    git(repo, ['worktree', 'add', '--quiet', '--detach', linked]);

    expect(await hooksDirOf(linked)).toBe(git(repo, ['rev-parse', '--path-format=absolute', '--git-path', 'hooks']));
  });
});

describe('PlumbingHookPathAdapter without an answer of Git (#1656)', () => {
  it.each(['', '\n', 'false', 'false\n', '.git/hooks/post-merge\n', 'false\n/post-merge\n'])('rejects the answer %j, which names no directory', async (printed) => {
    const plumbing: GitPlumbing = {
      emptyTree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
      execute: vi.fn().mockResolvedValue(printed),
      executeStream: vi.fn(),
    };

    await expect(new PlumbingHookPathAdapter({ plumbing, path }).resolveHooksDir('/repo')).rejects.toMatchObject({ code: 'E_ADAPTER_VALIDATION' });
  });

  it.each(['false\n hooks/post-merge', 'true\n hooks/post-merge\n', 'false\r\n hooks/post-merge\r\n'])('takes only the line ends from the answer %j', async (printed) => {
    const plumbing: GitPlumbing = {
      emptyTree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
      execute: vi.fn().mockResolvedValue(printed),
      executeStream: vi.fn(),
    };

    expect(await new PlumbingHookPathAdapter({ plumbing, path }).resolveHooksDir('/repo')).toBe('/repo/ hooks');
  });

  it.each([null, 1, 128])('rejects and guesses no directory after the exit code %s', async (code) => {
    const failure = Object.assign(new Error('no answer'), { details: { code } });
    const plumbing: GitPlumbing = {
      emptyTree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
      execute: vi.fn().mockRejectedValue(failure),
      executeStream: vi.fn(),
    };

    await expect(new PlumbingHookPathAdapter({ plumbing, path }).resolveHooksDir('/repo')).rejects.toBe(failure);
  });
});
