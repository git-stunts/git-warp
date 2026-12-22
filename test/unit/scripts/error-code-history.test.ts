import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import PendingListHistory from '../../../scripts/error-codes/PendingListHistory.ts';
import { PENDING_LIST } from '../../../scripts/error-codes/SourceTreeErrorCodes.ts';

const GIT_TIMEOUT_MS = 10_000;
const GUARD_FILE = 'scripts/error-codes/check-error-codes.ts';
const ENTRY = join(process.cwd(), 'scripts', 'error-codes', 'check-error-code-history.ts');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Pending fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
    cwd: root, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: 'pipe',
  }).trim();
}

function commit(root: string, message: string): string {
  git(root, 'add', '.');
  git(root, 'commit', '--allow-empty', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
}

function directory(): string {
  const root = mkdtempSync(join(tmpdir(), 'pending-history-'));
  roots.push(root);
  return root;
}

/** A repository whose `base` branch holds `basis` files, with `head` files committed on a branch from it. */
function repository(basis: Readonly<Record<string, string>>, head: Readonly<Record<string, string>>): string {
  const root = directory();
  git(root, 'init', '--quiet', '--initial-branch=base');
  for (const [path, content] of Object.entries(basis)) write(root, path, content);
  commit(root, 'base');
  git(root, 'switch', '--quiet', '--create', 'change');
  for (const [path, content] of Object.entries(head)) write(root, path, content);
  commit(root, 'change');
  return root;
}

describe('PendingListHistory', () => {
  it('accepts a pending list that shrinks from the branch point', () => {
    const root = repository({ [PENDING_LIST]: 'E_A_B\nE_C_D\n', [GUARD_FILE]: '' }, { [PENDING_LIST]: 'E_A_B\n' });

    expect(new PendingListHistory(root).check('base')).toEqual([]);
  });

  it('refuses each code that is new since the branch point', () => {
    const root = repository({ [PENDING_LIST]: 'E_A_B\n', [GUARD_FILE]: '' }, { [PENDING_LIST]: 'E_A_B\nE_NEW_ONE\n' });

    expect(new PendingListHistory(root).check('base')).toEqual([
      'pending code E_NEW_ONE is new since the branch point; give it an owner constant instead (#265)',
    ]);
  });

  it('accepts the list that introduces the guard', () => {
    const root = repository({ 'README.md': 'base\n' }, { [PENDING_LIST]: 'E_A_B\n', [GUARD_FILE]: '' });

    expect(new PendingListHistory(root).check('base')).toEqual([]);
  });

  it('refuses a branch point that has the guard but no pending list', () => {
    const root = repository({ [GUARD_FILE]: '' }, { [PENDING_LIST]: 'E_A_B\n' });

    expect(new PendingListHistory(root).check('base')).toEqual(['The branch point has the guard but no pending list']);
  });

  it.each([
    ['a missing current list', { [PENDING_LIST]: 'E_A_B\n' }, { 'README.md': 'x\n' }, 'base', 'The pending error-code list is missing'],
    ['a current list that does not parse', { [PENDING_LIST]: 'E_A_B\n' }, { [PENDING_LIST]: 'lower\n' }, 'base', 'pending list: line "lower" is not a new error code'],
    ['a branch-point list that does not parse', { [PENDING_LIST]: 'lower\n' }, { [PENDING_LIST]: 'E_A_B\n' }, 'base', 'pending list at the branch point: line "lower" is not a new error code'],
    ['an unknown base', { [PENDING_LIST]: 'E_A_B\n' }, { [PENDING_LIST]: 'E_A_B\n' }, 'no-such-base', 'Pending error-code history inspection failed: merge-base'],
  ])('refuses %s', (_name, basis, head, base, reason) => {
    const root = repository(basis, head);
    if (!(PENDING_LIST in head)) rmSync(join(root, PENDING_LIST));

    expect(new PendingListHistory(root).check(base)).toEqual([reason]);
  });

  it('refuses a branch point whose tree cannot be read', () => {
    const root = repository({ [PENDING_LIST]: 'E_A_B\nE_C_D\n' }, { [PENDING_LIST]: 'E_A_B\n' });
    const tree = git(root, 'rev-parse', 'base^{tree}');
    rmSync(join(root, '.git', 'objects', tree.slice(0, 2), tree.slice(2)));

    expect(new PendingListHistory(root).check('base')).toEqual(['Pending error-code history inspection failed: ls-tree']);
  });

  it('refuses a branch-point list that cannot be read', () => {
    const root = repository({ [PENDING_LIST]: 'E_A_B\nE_C_D\n' }, { [PENDING_LIST]: 'E_A_B\n' });
    const blob = git(root, 'rev-parse', `base:${PENDING_LIST}`);
    rmSync(join(root, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));

    expect(new PendingListHistory(root).check('base')).toEqual(['Pending error-code history inspection failed: show']);
  });

  it('refuses a directory that is not a repository', () => {
    const root = directory();
    write(root, PENDING_LIST, 'E_A_B\n');

    expect(new PendingListHistory(root).check('base')).toEqual(['Pending error-code history inspection failed: rev-parse']);
  });

  it('refuses a shallow clone', () => {
    const origin = repository({ [PENDING_LIST]: 'E_A_B\n' }, { [PENDING_LIST]: 'E_A_B\n' });
    const clone = directory();
    git(clone, 'clone', '--quiet', '--depth', '1', '--branch', 'change', `file://${origin}`, '.');

    expect(new PendingListHistory(clone).check('HEAD')).toEqual(['Complete history is required for the pending error-code list']);
  });

  it('refuses a criss-cross history with two merge bases', () => {
    const root = directory();
    git(root, 'init', '--quiet', '--initial-branch=base');
    write(root, PENDING_LIST, 'E_A_B\n');
    commit(root, 'root');
    git(root, 'switch', '--quiet', '--create', 'change');
    const side = commit(root, 'side');
    git(root, 'switch', '--quiet', 'base');
    const main = commit(root, 'main');
    git(root, 'merge', '--quiet', '--no-ff', '-m', 'main takes side', side);
    git(root, 'switch', '--quiet', 'change');
    git(root, 'merge', '--quiet', '--no-ff', '-m', 'side takes main', main);

    expect(new PendingListHistory(root).check('base')).toEqual(['One unambiguous merge base is required for the pending error-code list']);
  });

  // The command-line entry, run as a process: it prints the violations and exits 1, or confirms and exits 0.
  it.each([
    ['a shrinking list', 'E_A_B\n', 0, 'error codes: the pending list did not grow from its branch point\n', ''],
    ['a growing list', 'E_A_B\nE_NEW_ONE\n', 1, '', 'error codes: pending code E_NEW_ONE is new since the branch point; give it an owner constant instead (#265)\n'],
  ])('runs check-error-code-history.ts on %s', (_name, current, status, stdout, stderr) => {
    const root = repository({ [PENDING_LIST]: 'E_A_B\n', [GUARD_FILE]: '' }, { [PENDING_LIST]: current });
    const run = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', ENTRY, 'base'], { cwd: root, encoding: 'utf8' });

    expect({ status: run.status, stdout: run.stdout, stderr: run.stderr }).toEqual({ status, stdout, stderr });
  });
});
