import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const hookPath = fileURLToPath(new URL('../../../scripts/hooks/pre-push', import.meta.url));

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { force: true, recursive: true });
    }
  }
});

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'git-warp-pre-push-'));
  tempDirs.push(dir);
  return dir;
}

function writeExecutable(filePath: string, source: string): void {
  writeFileSync(filePath, source, 'utf8');
  chmodSync(filePath, 0o755);
}

function readLog(filePath: string): string[] {
  try {
    return readFileSync(filePath, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

type HookModeFlag = boolean | '1' | 'true' | '0';

type RunPrePushOptions = {
  full?: HookModeFlag;
  quick?: HookModeFlag;
  failCommand?: string | null;
  linkcheckAvailable?: boolean;
  inheritedGitRepositoryRoot?: string | null;
  assertGitEnvironmentCleared?: boolean;
  pushInput?: string;
  remoteName?: string;
  cwd?: string;
};

type HookStubs = {
  npmBin: string;
  npmLog: string;
  lycheeLog: string;
  eventLog: string;
  linkcheckBin: string;
};

function createHookStubs(linkcheckAvailable: boolean): HookStubs {
  const binDir = createTempDir();
  const npmBin = join(binDir, 'npm');
  const npmLog = join(binDir, 'npm.log');
  const lycheeLog = join(binDir, 'lychee.log');
  const eventLog = join(binDir, 'events.log');
  const linkcheckBin = join(binDir, 'warp-linkcheck-stub');

  writeExecutable(
    npmBin,
    [
      '#!/bin/sh',
      'set -eu',
      'cmd="$1"',
      'if [ "$cmd" = "run" ]; then',
      '  cmd="$2"',
      'fi',
      "printf '%s\\n' \"$cmd\" >> \"$WARP_NPM_LOG\"",
      "printf 'npm:%s\\n' \"$cmd\" >> \"$WARP_EVENT_LOG\"",
      'if [ "${WARP_ASSERT_GIT_ENV_CLEARED:-}" = "1" ]; then',
      '  if [ -n "${GIT_DIR:-}" ] || [ -n "${GIT_WORK_TREE:-}" ] || [ -n "${GIT_COMMON_DIR:-}" ] || [ -n "${GIT_INDEX_FILE:-}" ]; then',
      '    echo "repository-local Git environment leaked into npm gate" >&2',
      '    exit 97',
      '  fi',
      'fi',
      'if [ "${WARP_FAIL_NPM_CMD:-}" = "$cmd" ]; then',
      '  echo "stub npm failing for $cmd" >&2',
      '  exit 1',
      'fi',
      'exit 0',
      '',
    ].join('\n'),
  );

  if (linkcheckAvailable) {
    writeExecutable(
      linkcheckBin,
      [
        '#!/bin/sh',
        'set -eu',
        "printf '%s\\n' \"$*\" >> \"$WARP_LYCHEE_LOG\"",
        "printf 'linkcheck:%s\\n' \"$*\" >> \"$WARP_EVENT_LOG\"",
        'exit 0',
        '',
      ].join('\n'),
    );
  }

  return { npmBin, npmLog, lycheeLog, eventLog, linkcheckBin };
}

function applyModeFlag(env: Record<string, string | undefined>, key: string, value: HookModeFlag | undefined): void {
  if (value === true) {
    env[key] = '1';
  } else if (typeof value === 'string') {
    env[key] = value;
  }
}

function buildHookEnv(stubs: HookStubs, options: RunPrePushOptions): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    WARP_NPM_LOG: stubs.npmLog,
    WARP_LYCHEE_LOG: stubs.lycheeLog,
    WARP_NPM_BIN: stubs.npmBin,
    WARP_NPM_LAUNCHER: 'sh',
    WARP_EVENT_LOG: stubs.eventLog,
    WARP_LINKCHECK_BIN: stubs.linkcheckBin,
    WARP_LINKCHECK_LAUNCHER: 'sh',
  };

  delete env['WARP_FULL_PUSH'];
  delete env['WARP_QUICK_PUSH'];

  applyModeFlag(env, 'WARP_FULL_PUSH', options.full);
  applyModeFlag(env, 'WARP_QUICK_PUSH', options.quick);

  if (options.failCommand !== null && options.failCommand !== undefined) {
    env['WARP_FAIL_NPM_CMD'] = options.failCommand;
  }

  if (options.inheritedGitRepositoryRoot !== null && options.inheritedGitRepositoryRoot !== undefined) {
    env['GIT_DIR'] = join(options.inheritedGitRepositoryRoot, '.git');
    env['GIT_WORK_TREE'] = options.inheritedGitRepositoryRoot;
    env['GIT_COMMON_DIR'] = join(options.inheritedGitRepositoryRoot, '.git');
    env['GIT_INDEX_FILE'] = join(options.inheritedGitRepositoryRoot, '.git', 'test-index');
  }

  if (options.assertGitEnvironmentCleared === true) {
    env['WARP_ASSERT_GIT_ENV_CLEARED'] = '1';
  }

  return env;
}

function runPrePushHook(options: RunPrePushOptions = {}) {
  const stubs = createHookStubs(options.linkcheckAvailable ?? true);
  const env = buildHookEnv(stubs, options);
  const args = options.remoteName !== undefined ? [hookPath, options.remoteName] : [hookPath, 'origin'];

  const result = spawnSync('sh', args, {
    cwd: options.cwd ?? repoRoot,
    env,
    input: options.pushInput ?? '',
    encoding: 'utf8',
    timeout: 5000,
  });

  if (result.error) {
    throw result.error;
  }

  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    commands: readLog(stubs.npmLog),
    lycheeCalls: readLog(stubs.lycheeLog),
    events: readLog(stubs.eventLog),
  };
}

describe('scripts/hooks/pre-push', () => {
  it('runs only Gate P by default and invokes no npm or lychee gates', () => {
    const result = runPrePushHook();

    expect(result.status).toBe(0);
    expect(result.output).toContain('pre-push: cleared inherited Git repository environment');
    expect(result.output).toContain('[Gate P] Scanning exact outgoing Git objects for machine-local paths...');
    expect(result.output).toContain('[Gate P] Outgoing objects clean. Push authorized');
    expect(result.commands).toEqual([]);
    expect(result.lycheeCalls).toEqual([]);
    expect(result.events).toEqual([]);
  });

  it('stays in Gate-P-only mode when WARP_FULL_PUSH is 0', () => {
    const result = runPrePushHook({ full: '0' });

    expect(result.status).toBe(0);
    expect(result.output).toContain('[Gate P] Outgoing objects clean. Push authorized');
    expect(result.commands).toEqual([]);
    expect(result.lycheeCalls).toEqual([]);
  });

  it('blocks default push when Gate P rejects outgoing push input', () => {
    const result = runPrePushHook({
      remoteName: 'origin',
      pushInput: 'refs/heads/feat malformed-oid refs/heads/feat 0000000000000000000000000000000000000000\n',
    });

    expect(result.status).not.toBe(0);
    expect(result.output).toContain('Malformed pre-push object id');
    expect(result.commands).toEqual([]);
    expect(result.lycheeCalls).toEqual([]);
  });

  it('exits 1 when invoked outside a Git repository', () => {
    const outsideDir = createTempDir();
    const result = runPrePushHook({ cwd: outsideDir });

    expect(result.status).toBe(1);
    expect(result.output).toContain('pre-push: unable to locate repo root');
    expect(result.commands).toEqual([]);
  });

  it('clears inherited repository-local Git environment before running child gates under WARP_FULL_PUSH=1', () => {
    const inheritedGitRepositoryRoot = createTempDir();
    const init = spawnSync('git', ['init', '--quiet', inheritedGitRepositoryRoot], {
      encoding: 'utf8',
    });
    expect(init.status, init.stderr).toBe(0);

    const result = runPrePushHook({
      full: true,
      quick: true,
      inheritedGitRepositoryRoot,
      assertGitEnvironmentCleared: true,
    });

    expect(result.status).toBe(0);
    expect(result.output).toContain('pre-push: cleared inherited Git repository environment');
  });

  it('runs the optional link check before the blocking npm gates under WARP_FULL_PUSH=1', () => {
    const result = runPrePushHook({ full: true, quick: true });

    expect(result.status).toBe(0);
    expect(result.events[0]).toBe('linkcheck:--config .lychee.toml --include-fragments **/*.md');
    expect(result.events.slice(1).sort()).toEqual([
      'npm:lint',
      'npm:lint:docs-topology',
      'npm:lint:md',
      'npm:lint:md:code',
      'npm:typecheck:consumer',
      'npm:typecheck:policy',
      'npm:typecheck:src',
      'npm:typecheck:surface',
      'npm:typecheck:test',
    ]);
  });

  it('skips Gate 9 when WARP_FULL_PUSH=1 is paired with WARP_QUICK_PUSH=true', () => {
    const result = runPrePushHook({ full: '1', quick: 'true' });

    expect(result.status).toBe(0);
    expect(result.output).toContain('WARP_QUICK_PUSH: quick mode active — Gate 9 (unit tests) will be skipped');
    expect(result.output).toContain('[Gates 1-8] Running lint + typecheck + policy + consumer type test + surface validator + markdown gates + docs topology...');
    expect(result.output).toContain('[Gate 9] Skipped (WARP_QUICK_PUSH quick mode)');
    expect([...result.commands].sort()).toEqual([
      'lint',
      'lint:docs-topology',
      'lint:md',
      'lint:md:code',
      'typecheck:consumer',
      'typecheck:policy',
      'typecheck:src',
      'typecheck:surface',
      'typecheck:test',
    ]);
    expect(result.lycheeCalls).toEqual(['--config .lychee.toml --include-fragments **/*.md']);
  });

  it('skips Gate 0 under WARP_FULL_PUSH=1 when the launcher target is unavailable', () => {
    const result = runPrePushHook({ full: true, quick: true, linkcheckAvailable: false });

    expect(result.status).toBe(0);
    expect(result.output).toContain('[Gate 0] Link check skipped (lychee not installed)');
    expect(result.lycheeCalls).toEqual([]);
  });

  const fullPushFlags: ReadonlyArray<'1' | 'true'> = ['1', 'true'];

  it.each(fullPushFlags)('runs Gate 9 unit tests when WARP_FULL_PUSH=%s', (flag) => {
    const result = runPrePushHook({ full: flag });

    expect(result.status).toBe(0);
    expect(result.output).toContain('[Gate 9] Running stable unit-test shards...');
    expect([...result.commands].sort()).toEqual([
      'lint',
      'lint:docs-topology',
      'lint:md',
      'lint:md:code',
      'test:local',
      'typecheck:consumer',
      'typecheck:policy',
      'typecheck:src',
      'typecheck:surface',
      'typecheck:test',
    ]);
  });

  const failureCases: ReadonlyArray<readonly [string, string]> = [
    ['typecheck:src', 'BLOCKED — Gate 1a FAILED: Source typecheck (tsconfig.src.json)'],
    ['typecheck:test', 'BLOCKED — Gate 1b FAILED: Test typecheck (tsconfig.test.json)'],
    ['typecheck:policy', 'BLOCKED — Gate 2 FAILED: IRONCLAD policy (any/wildcard/ts-ignore ban)'],
    ['typecheck:consumer', 'BLOCKED — Gate 3 FAILED: Consumer type surface test'],
    ['lint', 'BLOCKED — Gate 4 FAILED: ESLint (includes no-explicit-any)'],
    ['typecheck:surface', 'BLOCKED — Gate 5 FAILED: Declaration surface validator'],
    ['lint:md', 'BLOCKED — Gate 6 FAILED: Markdown lint'],
    ['lint:md:code', 'BLOCKED — Gate 7 FAILED: Markdown JS/TS code-sample syntax check'],
    ['lint:docs-topology', 'BLOCKED — Gate 8 FAILED: Public documentation topology'],
    ['test:local', 'BLOCKED — Gate 9 FAILED: Unit tests'],
  ];

  for (const [failCommand, expectedMessage] of failureCases) {
    it(`reports ${expectedMessage} under WARP_FULL_PUSH=1`, () => {
      const result = runPrePushHook({
        full: true,
        quick: failCommand !== 'test:local',
        failCommand,
      });

      expect(result.status).toBe(1);
      expect(result.output).toContain(expectedMessage);
    });
  }
});
