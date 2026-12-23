import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runHistoryCommand } from '../../../scripts/error-codes/ErrorCodeCommandLine.ts';
import ErrorCodeListHistory from '../../../scripts/error-codes/ErrorCodeListHistory.ts';
import ErrorCodePolicyRefusal from '../../../scripts/error-codes/ErrorCodePolicyRefusal.ts';
import ErrorCodeRetirements from '../../../scripts/error-codes/ErrorCodeRetirements.ts';
import { PENDING_LIST, PINNED_LIST, RETIREMENT_LIST } from '../../../scripts/error-codes/SourceTreeErrorCodes.ts';
import RecordingProcess from '../../helpers/RecordingProcess.ts';

const GIT_TIMEOUT_MS = 10_000;
const GUARD_FILE = 'scripts/error-codes/check-error-codes.ts';
const ENTRY = join(process.cwd(), 'scripts', 'error-codes', 'check-error-code-history.ts');
const PASSED = 'error codes: the lists changed only as the policy allows since the branch point\n';
const GROWTH = 'pending code E_NEW_ONE is new since the branch point; give it an owner constant instead (#265)';
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

type Files = Readonly<Record<string, string>>;

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=List fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
    cwd: root, encoding: 'utf8', timeout: GIT_TIMEOUT_MS, stdio: 'pipe',
  }).trim();
}

function commit(root: string, message: string): string {
  git(root, 'add', '.');
  git(root, 'commit', '--allow-empty', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
}

function directory(): string {
  const root = mkdtempSync(join(tmpdir(), 'error-code-lists-'));
  roots.push(root);
  return root;
}

/** The three list files plus the guard, as a commit holds them. */
function lists(pending: string, pinned: string, retirements = '# retirements\n'): Files {
  return { [PENDING_LIST]: pending, [PINNED_LIST]: pinned, [RETIREMENT_LIST]: retirements, [GUARD_FILE]: '' };
}

/** A repository whose `base` branch holds `basis`, with `head` committed on the branch `change` from it. */
function repository(basis: Files, head: Files): string {
  const root = directory();
  git(root, 'init', '--quiet', '--initial-branch=base');
  for (const [path, content] of Object.entries(basis)) write(root, path, content);
  commit(root, 'base');
  git(root, 'switch', '--quiet', '--create', 'change');
  for (const [path, content] of Object.entries(head)) write(root, path, content);
  commit(root, 'change');
  return root;
}

function deleteObject(root: string, revision: string): void {
  const id = git(root, 'rev-parse', revision);
  rmSync(join(root, '.git', 'objects', id.slice(0, 2), id.slice(2)));
}

describe('ErrorCodeListHistory', () => {
  it.each([
    ['a shrinking pending list', lists('E_A_B\nE_C_D\n', 'E_A_B\n'), lists('E_A_B\n', 'E_A_B\n')],
    ['a pinned value retired with a reason', lists('', 'E_A_B\nE_GONE\n'), lists('', 'E_A_B\n', 'E_GONE #1547: the fallback was deleted\n')],
    ['the change that introduces the guard', { 'README.md': 'base\n' }, lists('E_A_B\n', 'E_A_B\n')],
  ])('accepts %s', (_name, basis, head) => {
    expect(new ErrorCodeListHistory(repository(basis, head)).check('base')).toEqual([]);
  });

  it.each([
    ['a pending code that is new', lists('E_A_B\n', 'E_A_B\n'), lists('E_A_B\nE_NEW_ONE\n', 'E_A_B\n'), GROWTH],
    ['a pinned value removed without a retirement', lists('', 'E_A_B\nE_GONE\n'), lists('', 'E_A_B\n'),
      `pinned value E_GONE was removed without a retirement; add "E_GONE <issue or PR: reason>" to ${RETIREMENT_LIST}`],
    ['a retired value that is still pinned', lists('', 'E_A_B\n'), lists('', 'E_A_B\n', 'E_A_B #1: retired\n'),
      `retired value E_A_B is still pinned; delete it from ${PINNED_LIST}`],
    ['a branch point with the guard but not both lists', { [GUARD_FILE]: '' }, lists('E_A_B\n', 'E_A_B\n'),
      'The branch point has the guard but not both lists'],
    ['a branch-point list that does not parse', lists('lower\n', 'E_A_B\n'), lists('E_A_B\n', 'E_A_B\n'),
      'At the branch point, pending list: line "lower" is not a new error code'],
    ['a current list that does not parse', lists('E_A_B\n', 'E_A_B\n'), lists('lower\n', 'E_A_B\n'), 'pending list: line "lower" is not a new error code'],
    ['a retirement without a reason', lists('', 'E_A_B\n'), lists('', 'E_A_B\n', 'E_GONE\n'),
      'retirement list: line "E_GONE" is not a new code with a reason'],
  ])('refuses %s', (_name, basis, head, reason) => {
    expect(new ErrorCodeListHistory(repository(basis, head)).check('base')).toEqual([reason]);
  });

  it.each([PENDING_LIST, PINNED_LIST, RETIREMENT_LIST])('refuses a missing current %s', (list) => {
    const root = repository(lists('E_A_B\n', 'E_A_B\n'), {});
    rmSync(join(root, list));

    expect(new ErrorCodeListHistory(root).check('base')).toEqual([`${list} is missing`]);
  });

  it('refuses an unknown base', () => {
    const root = repository(lists('E_A_B\n', 'E_A_B\n'), {});

    expect(new ErrorCodeListHistory(root).check('no-such-base')).toEqual(['Error-code list history inspection failed: merge-base']);
  });

  it.each([
    ['tree', 'base^{tree}', 'ls-tree'],
    ['pending list', `base:${PENDING_LIST}`, 'show'],
    ['pinned list', `base:${PINNED_LIST}`, 'show'],
  ])('refuses a branch point whose %s cannot be read', (_name, revision, command) => {
    // Distinct contents, so each list is its own blob and only the named object goes.
    const root = repository(lists('E_A_B\nE_C_D\n', 'E_A_B\nE_C_D\nE_E_F\n'), lists('E_A_B\n', 'E_A_B\nE_C_D\nE_E_F\n'));
    deleteObject(root, revision);

    expect(new ErrorCodeListHistory(root).check('base')).toEqual([`Error-code list history inspection failed: ${command}`]);
  });

  it('refuses a directory that is not a repository', () => {
    const root = directory();
    for (const [path, content] of Object.entries(lists('E_A_B\n', 'E_A_B\n'))) write(root, path, content);

    expect(new ErrorCodeListHistory(root).check('base')).toEqual(['Error-code list history inspection failed: rev-parse']);
  });

  it('refuses a shallow clone', () => {
    const origin = repository(lists('E_A_B\n', 'E_A_B\n'), {});
    const clone = directory();
    git(clone, 'clone', '--quiet', '--depth', '1', '--branch', 'change', `file://${origin}`, '.');

    expect(new ErrorCodeListHistory(clone).check('HEAD')).toEqual(['Complete history is required for the error-code lists']);
  });

  it('refuses a criss-cross history with two merge bases', () => {
    const root = directory();
    git(root, 'init', '--quiet', '--initial-branch=base');
    for (const [path, content] of Object.entries(lists('E_A_B\n', 'E_A_B\n'))) write(root, path, content);
    commit(root, 'root');
    git(root, 'switch', '--quiet', '--create', 'change');
    const side = commit(root, 'side');
    git(root, 'switch', '--quiet', 'base');
    const main = commit(root, 'main');
    git(root, 'merge', '--quiet', '--no-ff', '-m', 'main takes side', side);
    git(root, 'switch', '--quiet', 'change');
    git(root, 'merge', '--quiet', '--no-ff', '-m', 'side takes main', main);

    expect(new ErrorCodeListHistory(root).check('base')).toEqual(['One unambiguous merge base is required for the error-code lists']);
  });
});

describe('ErrorCodeRetirements', () => {
  it('reads one code and reason per line and skips blank lines and comments', () => {
    const parsed = ErrorCodeRetirements.parse('# header\n\nE_GONE   #1547: deleted\n');

    expect(parsed instanceof ErrorCodeRetirements ? [...parsed.reasons] : parsed).toEqual([['E_GONE', '#1547: deleted']]);
  });

  it.each([
    ['a line without a reason', 'E_GONE'],
    ['a line whose code is not a code', 'gone #1: reason'],
    ['a code retired twice', 'E_GONE #1: one\nE_GONE #2: two'],
  ])('refuses %s', (_name, text) => {
    expect(ErrorCodeRetirements.parse(text)).toBeInstanceOf(ErrorCodePolicyRefusal);
  });
});

describe('runHistoryCommand', () => {
  it.each([
    ['allowed changes', 'E_A_B\n', ['base'], 0, PASSED, ''],
    ['a growing pending list', 'E_A_B\nE_NEW_ONE\n', ['base'], 1, '', `error codes: ${GROWTH}\n`],
    ['the default base, origin/main, which the fixture lacks', 'E_A_B\n', [], 1, '',
      'error codes: Error-code list history inspection failed: merge-base\n'],
  ])('writes %s to the process and sets its exit code', (_name, pending, argv, exitCode, stdout, stderr) => {
    const host = new RecordingProcess();

    runHistoryCommand(host, repository(lists('E_A_B\n', 'E_A_B\n'), lists(pending, 'E_A_B\n')), argv);

    expect(host.record()).toEqual({ exitCode, stdout, stderr });
  });

  // Evidence for the entry file itself, run as a process: it passes the real process to runHistoryCommand.
  it.each([
    ['allowed changes', 'E_A_B\n', 0, PASSED, ''],
    ['a growing pending list', 'E_A_B\nE_NEW_ONE\n', 1, '', `error codes: ${GROWTH}\n`],
  ])('runs check-error-code-history.ts on %s', (_name, pending, status, stdout, stderr) => {
    const root = repository(lists('E_A_B\n', 'E_A_B\n'), lists(pending, 'E_A_B\n'));
    const run = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', ENTRY, 'base'], { cwd: root, encoding: 'utf8' });

    expect({ status: run.status, stdout: run.stdout, stderr: run.stderr }).toEqual({ status, stdout, stderr });
  });
});
