import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import TrackedMarkdownFiles from '../../../scripts/mermaid/TrackedMarkdownFiles.ts';

const DIAGRAM = '```mermaid\ngraph TD\nA --> B\n```\n';
const temporaryDirectories: string[] = [];

async function createDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'git-warp-tracked-markdown-'));
  temporaryDirectories.push(directory);
  return directory;
}

function git(repository: string, ...args: readonly string[]): void {
  execFileSync('git', args, { cwd: repository, stdio: 'pipe' });
}

async function writeMarkdown(repository: string, path: string): Promise<void> {
  const absolute = join(repository, path);
  await mkdir(join(absolute, '..'), { recursive: true });
  await writeFile(absolute, DIAGRAM, 'utf8');
}

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { force: true, recursive: true });
  }
});

describe('Markdown selection for Mermaid validation (#1305)', () => {
  it('lists only the Markdown files that Git tracks, not an ignored worktree copy', async () => {
    const repository = await createDirectory();
    git(repository, 'init', '--quiet');
    await writeFile(join(repository, '.gitignore'), '.claude/\n', 'utf8');
    await writeMarkdown(repository, 'README.md');
    await writeMarkdown(repository, 'docs/guide.md');
    git(repository, 'add', '.gitignore', 'README.md', 'docs/guide.md');
    await writeMarkdown(repository, '.claude/worktrees/agent/README.md');
    await writeMarkdown(repository, '.claude/worktrees/agent/docs/guide.md');
    await writeMarkdown(repository, 'scratch.md');

    const files = await new TrackedMarkdownFiles(repository).list();

    expect(files).toEqual([join(repository, 'README.md'), join(repository, 'docs/guide.md')]);
    expect(Object.isFrozen(files)).toBe(true);
  });

  it('lists a tracked file whose name has non-ASCII characters', async () => {
    const repository = await createDirectory();
    git(repository, 'init', '--quiet');
    await writeMarkdown(repository, 'docs/größe.md');
    git(repository, 'add', 'docs/größe.md');

    expect(await new TrackedMarkdownFiles(repository).list()).toEqual([join(repository, 'docs/größe.md')]);
  });

  it('leaves out a tracked file that is deleted from the working tree', async () => {
    const repository = await createDirectory();
    git(repository, 'init', '--quiet');
    await writeMarkdown(repository, 'kept.md');
    await writeMarkdown(repository, 'removed.md');
    git(repository, 'add', 'kept.md', 'removed.md');
    await rm(join(repository, 'removed.md'));

    expect(await new TrackedMarkdownFiles(repository).list()).toEqual([join(repository, 'kept.md')]);
  });

  it('deduplicates unmerged index stages during a merge conflict', async () => {
    const repository = await createDirectory();
    git(repository, 'init', '--quiet');
    git(repository, 'config', 'user.email', 'test@example.com');
    git(repository, 'config', 'user.name', 'Test User');
    await writeMarkdown(repository, 'CONFLICT.md');
    git(repository, 'add', 'CONFLICT.md');
    git(repository, 'commit', '-m', 'base', '--quiet');

    git(repository, 'checkout', '-b', 'side', '--quiet');
    await writeFile(join(repository, 'CONFLICT.md'), '# Side\n', 'utf8');
    git(repository, 'commit', '-am', 'side', '--quiet');

    git(repository, 'checkout', '-', '--quiet');
    await writeFile(join(repository, 'CONFLICT.md'), '# Main\n', 'utf8');
    git(repository, 'commit', '-am', 'main', '--quiet');

    try {
      git(repository, 'merge', 'side', '--quiet');
    } catch {
      // Expected merge conflict leaves stages 1, 2, and 3 in the index.
    }

    expect(await new TrackedMarkdownFiles(repository).list()).toEqual([join(repository, 'CONFLICT.md')]);
  });

  it('excludes tracked symbolic links, including broken links', async () => {
    const repository = await createDirectory();
    const outside = await createDirectory();
    await writeFile(join(outside, 'secret.md'), DIAGRAM, 'utf8');

    git(repository, 'init', '--quiet');
    await writeMarkdown(repository, 'regular.md');
    await symlink(join(outside, 'secret.md'), join(repository, 'linked.md'));
    await symlink(join(outside, 'missing.md'), join(repository, 'broken.md'));
    git(repository, 'add', 'regular.md', 'linked.md', 'broken.md');

    expect(await new TrackedMarkdownFiles(repository).list()).toEqual([join(repository, 'regular.md')]);
  });

  it('fails when the root is not a Git working tree', async () => {
    const directory = await createDirectory();
    await writeMarkdown(directory, 'README.md');

    await expect(new TrackedMarkdownFiles(directory).list()).rejects.toThrow(
      /Mermaid validation could not list tracked Markdown files/u,
    );
  });
});
