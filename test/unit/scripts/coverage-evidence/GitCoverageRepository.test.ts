import { describe, expect, it } from 'vitest';

import GitCoverageRepository from '../../../../scripts/coverage-evidence/GitCoverageRepository.ts';
import FakeCommandRunner from './FakeCommandRunner.ts';

// Oracle: git-stunts/git-warp#1297. The touched-line diff and the tracked paths come from
// exact git commands that do not depend on local diff settings.

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);

describe('GitCoverageRepository', () => {
  it('reads the current head and the merge base without trailing newlines', () => {
    const commands = new FakeCommandRunner((line) => (line.startsWith('git rev-parse') ? `${HEAD}\n` : `${BASE}\n`));
    const repository = new GitCoverageRepository(commands);

    expect(repository.currentHead()).toBe(HEAD);
    expect(repository.mergeBase('origin/main', HEAD)).toBe(BASE);
    expect(commands.calls).toEqual([
      'git rev-parse --verify HEAD^{commit}',
      `git merge-base origin/main^{commit} ${HEAD}^{commit}`,
    ]);
  });

  it.each([['', false], [' M vitest.config.ts\n', true]])('reports local changes of a path from git status %j', (status, changed) => {
    const commands = new FakeCommandRunner(() => status);

    expect(new GitCoverageRepository(commands).changesAgainstHead('vitest.config.ts')).toBe(changed);
    expect(commands.calls).toEqual(['git status --porcelain -- vitest.config.ts']);
  });

  it('reads the NUL-separated tracked paths of a head, spaces included', () => {
    const commands = new FakeCommandRunner(() => 'src/a.ts\0docs/with space.md\0');

    expect([...new GitCoverageRepository(commands).trackedPaths(HEAD)]).toEqual(['src/a.ts', 'docs/with space.md']);
    expect(commands.calls).toEqual([`git ls-tree -r -z --name-only ${HEAD}^{commit}`]);
  });

  it('reads the text of a file at a head', () => {
    const commands = new FakeCommandRunner(() => 'const a = 1;\n');

    expect(new GitCoverageRepository(commands).fileAt(HEAD, 'src/with space.ts')).toBe('const a = 1;\n');
    expect(commands.calls).toEqual([`git cat-file blob ${HEAD}:src/with space.ts`]);
  });

  it('asks for a zero-context diff with fixed prefixes and no external diff tools', () => {
    const commands = new FakeCommandRunner(() => 'diff text');

    expect(new GitCoverageRepository(commands).touchedLineDiff(BASE, HEAD)).toBe('diff text');
    expect(commands.calls).toEqual([`git -c core.quotePath=false diff -U0 --no-color --no-ext-diff --no-textconv --find-renames `
      + `--src-prefix=a/ --dst-prefix=b/ ${BASE} ${HEAD}`]);
  });
});
