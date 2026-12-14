import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const repoScriptsDir = join(repoRoot, 'scripts');
const repoFenceFile = join(repoRoot, 'contracts', 'any-fence.json');
const repoNodeModules = join(repoRoot, 'node_modules');
const repoNodeBin = join(repoNodeModules, '.bin');
const HOOK_TIMEOUT_MS = 30_000;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const directory = tempDirs.pop();
    if (directory !== undefined) {
      rmSync(directory, { force: true, recursive: true });
    }
  }
});

function cleanGitEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  delete env['GIT_DIR'];
  delete env['GIT_WORK_TREE'];
  delete env['GIT_COMMON_DIR'];
  delete env['GIT_INDEX_FILE'];
  delete env['GIT_PREFIX'];
  env['GIT_CONFIG_GLOBAL'] = '/dev/null';
  env['GIT_CONFIG_NOSYSTEM'] = '1';
  env['PATH'] = env['PATH'] !== undefined
    ? `${repoNodeBin}${delimiter}${env['PATH']}`
    : repoNodeBin;
  return env;
}

function git(repository: string, ...args: readonly string[]): void {
  execFileSync('git', args, {
    cwd: repository,
    env: cleanGitEnv(),
    stdio: 'pipe',
  });
}

function createFixtureRepository(): string {
  const repository = mkdtempSync(join(tmpdir(), 'git-warp-pre-commit-'));
  tempDirs.push(repository);

  git(repository, 'init', '--quiet');
  git(repository, 'config', 'user.name', 'Pre-Commit Test');
  git(repository, 'config', 'user.email', 'pre-commit@example.invalid');
  git(repository, 'commit', '--allow-empty', '--quiet', '-m', 'fixture init');

  cpSync(repoScriptsDir, join(repository, 'scripts'), { recursive: true });
  mkdirSync(join(repository, 'contracts'), { recursive: true });
  copyFileSync(repoFenceFile, join(repository, 'contracts', 'any-fence.json'));
  symlinkSync(repoNodeModules, join(repository, 'node_modules'));

  writeFileSync(
    join(repository, 'package.json'),
    '{"name":"pre-commit-fixture","private":true,"type":"module"}\n',
    'utf8',
  );
  writeFileSync(
    join(repository, 'eslint.config.mjs'),
    [
      "import tseslint from 'typescript-eslint';",
      '',
      'export default tseslint.config(...tseslint.configs.recommended);',
      '',
    ].join('\n'),
    'utf8',
  );

  return repository;
}

function stageFile(repository: string, relPath: string, content: string): void {
  const target = join(repository, relPath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, 'utf8');
  git(repository, 'add', relPath);
}

function runPreCommitHook(repository: string): {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly output: string;
} {
  const result = spawnSync('sh', [join(repository, 'scripts', 'hooks', 'pre-commit')], {
    cwd: repository,
    env: cleanGitEnv(),
    encoding: 'utf8',
    timeout: HOOK_TIMEOUT_MS,
  });

  expect(result.error).toBeUndefined();

  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    output: `${result.stdout}${result.stderr}`,
  };
}

describe('scripts/hooks/pre-commit Gate 1 TypeScript selection', () => {
  it('fails Gate 1 when a staged .ts file has an ESLint violation', () => {
    const repository = createFixtureRepository();
    stageFile(repository, 'src/violation.ts', 'export const bad: any = 1;\n');

    const result = runPreCommitHook(repository);

    expect(result.status).not.toBe(0);
    expect(result.output).toContain('[IRONCLAD] Running ESLint on staged files...');
    expect(result.output).toContain('@typescript-eslint/no-explicit-any');
    expect(result.output).not.toContain('[IRONCLAD] All gates passed.');
  });

  it('runs ESLint and passes when a staged .ts file is clean', () => {
    const repository = createFixtureRepository();
    stageFile(repository, 'src/clean.ts', 'export const answer: number = 42;\n');

    const result = runPreCommitHook(repository);

    expect(result.status).toBe(0);
    expect(result.output).toContain('[IRONCLAD] Running ESLint on staged files...');
    expect(result.output).toContain('[IRONCLAD] ESLint passed.');
    expect(result.output).toContain('[IRONCLAD] All gates passed.');
  });

  it.each([
    ['src/mod.mts', 'export const bad: any = 1;\n', '@typescript-eslint/no-explicit-any'],
    ['src/mod.cts', 'export const bad: any = 1;\n', '@typescript-eslint/no-explicit-any'],
    ['src/mod.js', 'const unused = 1;\n', '@typescript-eslint/no-unused-vars'],
  ])('selects staged %s for Gate 1 ESLint', (relPath, content, expectedRule) => {
    const repository = createFixtureRepository();
    stageFile(repository, relPath, content);

    const result = runPreCommitHook(repository);

    expect(result.status).not.toBe(0);
    expect(result.output).toContain('[IRONCLAD] Running ESLint on staged files...');
    expect(result.output).toContain(expectedRule);
  });

  it('lints staged .ts filenames containing spaces', () => {
    const repository = createFixtureRepository();
    stageFile(repository, 'src/spaced file.ts', 'export const bad: any = 1;\n');

    const result = runPreCommitHook(repository);

    expect(result.status).not.toBe(0);
    expect(result.output).toContain('@typescript-eslint/no-explicit-any');
  });

  it('lints a file renamed to .ts in Gate 1', () => {
    const repository = createFixtureRepository();
    stageFile(repository, 'src/legacy.txt', 'export const bad: any = 1;\n');
    git(repository, 'commit', '--quiet', '-m', 'add txt file');
    git(repository, 'mv', 'src/legacy.txt', 'src/renamed.ts');

    const result = runPreCommitHook(repository);

    expect(result.status).not.toBe(0);
    expect(result.output).toContain('[IRONCLAD] Running ESLint on staged files...');
    expect(result.output).toContain('@typescript-eslint/no-explicit-any');
  });

  it('skips Gate 1 ESLint and passes when only non-JS/TS files are staged', () => {
    const repository = createFixtureRepository();
    stageFile(repository, 'README.md', '# Fixture readme\n');

    const result = runPreCommitHook(repository);

    expect(result.status).toBe(0);
    expect(result.output).not.toContain('[IRONCLAD] Running ESLint on staged files...');
    expect(result.output).toContain('[IRONCLAD] Running TS policy check...');
    expect(result.output).toContain('[IRONCLAD] All gates passed.');
  });
});
