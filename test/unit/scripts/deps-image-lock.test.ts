import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// Size: small. Real launcher script with a stub docker that controls the dependency-image lock.
// Oracle: a stale lock is never removed automatically, and a run removes only a lock it still owns.

const shell = execFileSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim();
const fixtures: string[] = [];

function fixture(stub: string) {
  const directory = mkdtempSync(join(tmpdir(), 'deps lock '));
  fixtures.push(directory);
  const root = join(directory, 'host');
  const copied = join(directory, 'copied');
  const commands = join(directory, 'commands');
  const temp = join(directory, 'tmp');
  for (const path of [join(root, 'scripts'), join(root, 'docker'), copied, commands, temp]) mkdirSync(path, { recursive: true });
  writeFileSync(join(root, 'scripts/RunDockerTestContainer.sh'), readFileSync(resolve('scripts/RunDockerTestContainer.sh')));
  chmodSync(join(root, 'scripts/RunDockerTestContainer.sh'), 0o755);
  writeFileSync(join(root, 'docker/Dockerfile.node22-slim'), 'FROM scratch\n');
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n');
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });
  const docker = join(commands, 'docker');
  writeFileSync(docker, `#!${shell}
set -euo pipefail
case "$1" in
  image)
    if [[ "$3" == git-warp-deps:* ]]; then
      ${stub}
    fi
    exit 0;;
  build) ${stub.includes('takeover') ? 'printf "1\\n" > "$TMPDIR"/git-warp-deps-*.lock/pid' : 'exit 99'};;
  run|compose) echo controlled-container;;
  exec) cat >/dev/null; exit 0;;
  cp|stop|rm) :;;
  *) exit 93;;
esac
`);
  chmodSync(docker, 0o755);
  return { root, commands, temp };
}

function sleepStub(input: ReturnType<typeof fixture>, body: string) {
  const sleep = join(input.commands, 'sleep');
  writeFileSync(sleep, `#!${shell}
set -euo pipefail
${body}
`);
  chmodSync(sleep, 0o755);
}

// A waiter gives up after 600 one-second polls, so waiting cases need a longer harness timeout.
function run(input: ReturnType<typeof fixture>, extraEnv: Record<string, string> = {}, timeout = 20000) {
  return spawnSync(shell, [join(input.root, 'scripts/RunDockerTestContainer.sh'), '0', '0', '1', 'none', '--', 'true'], {
    encoding: 'utf8',
    timeout,
    cwd: input.root,
    env: { PATH: [input.commands, dirname(process.execPath), dirname(shell), '/usr/bin', '/bin'].join(delimiter), TMPDIR: input.temp, ...extraEnv },
  });
}

// Makes `kill -0 1` fail with EPERM, as it does for a live process owned by another user.
// Root in the container can always signal pid 1, so the EPERM branch is forced through BASH_ENV.
function epermKillEnv(input: ReturnType<typeof fixture>) {
  const file = join(input.commands, 'eperm-kill.sh');
  writeFileSync(file, `kill() { if [[ "$1" == "-0" && "$2" == "1" ]]; then echo "bash: kill: (1) - Operation not permitted" >&2; return 1; fi; builtin kill "$@"; }\n`);
  return { BASH_ENV: file };
}

function lockDirs(temp: string) {
  return execFileSync('sh', ['-c', `ls -d "${temp}"/git-warp-deps-*.lock 2>/dev/null || true`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
}

function onlyLockDir(locks: string[]): string {
  const [lock] = locks;
  if (lock === undefined) throw new Error("expected exactly one dependency lock directory");
  return lock;
}

afterEach(() => {
  for (const directory of fixtures.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('dependency image lock ownership', () => {
  it('stops and leaves a stale lock in place instead of removing it and taking over', () => {
    const input = fixture(`mkdir -p "$TMPDIR/git-warp-deps-\${3#git-warp-deps:}.lock"
      printf '999999\\n' > "$TMPDIR/git-warp-deps-\${3#git-warp-deps:}.lock/pid"
      exit 1`);
    const result = run(input);
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stderr).toContain('held by dead pid 999999');
    expect(result.stderr).toContain('rm -rf');
    const locks = lockDirs(input.temp);
    expect(locks).toHaveLength(1);
    expect(readFileSync(join(onlyLockDir(locks), 'pid'), 'utf8').trim()).toBe('999999');
  });

  it('does not remove a lock that another run took over while this run was building', () => {
    const input = fixture('exit 1 # takeover');
    const result = run(input);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const locks = lockDirs(input.temp);
    expect(locks, 'lock taken over by another run must survive this run').toHaveLength(1);
    expect(readFileSync(join(onlyLockDir(locks), 'pid'), 'utf8').trim()).toBe('1');
    expect(existsSync(join(onlyLockDir(locks), 'pid'))).toBe(true);
  });

  it('keeps waiting on a live owner whose kill -0 returns EPERM and never reports it dead', () => {
    // Pid 1 owned by a lock. kill -0 1 is forced to EPERM, so process_alive must classify it as alive.
    const input = fixture('mkdir -p "$TMPDIR/git-warp-deps-${3#git-warp-deps:}.lock"; printf "1\\n" > "$TMPDIR/git-warp-deps-${3#git-warp-deps:}.lock/pid"; exit 1');
    sleepStub(input, 'exit 0');
    const result = run(input, epermKillEnv(input), 120000);
    expect(result.stderr).not.toContain('dead pid');
    expect(result.stderr).toContain('Timed out waiting for dependency image lock');
    expect(result.status).toBe(1);
    const locks = lockDirs(input.temp);
    expect(locks, 'a live owner lock is never removed').toHaveLength(1);
    expect(readFileSync(join(onlyLockDir(locks), 'pid'), 'utf8').trim()).toBe('1');
  });

  it('a waiter that lost the race to a competing waiter keeps waiting and leaves that waiter\'s lock alone', () => {
    // Owner releases its lock; a competing waiter takes it (pid 1, alive) before this run's next mkdir.
    // This run must not treat the lock as its own, must not remove it, and must keep waiting.
    const input = fixture('mkdir -p "$TMPDIR/git-warp-deps-${3#git-warp-deps:}.lock"; printf "1\\n" > "$TMPDIR/git-warp-deps-${3#git-warp-deps:}.lock/pid"; exit 1');
    sleepStub(input, `marker="$TMPDIR/competitor-took-lock"
if [[ ! -e "$marker" ]]; then
  : > "$marker"
  for dir in "$TMPDIR"/git-warp-deps-*.lock; do rm -rf "$dir"; mkdir "$dir"; printf '1\\n' > "$dir/pid"; done
fi
exit 0`);
    const result = run(input, {}, 120000);
    expect(result.stderr).not.toContain('dead pid');
    expect(result.stderr).toContain('Timed out waiting for dependency image lock');
    expect(result.status).toBe(1);
    const locks = lockDirs(input.temp);
    expect(locks, 'the competing waiter\'s lock must survive').toHaveLength(1);
    expect(readFileSync(join(onlyLockDir(locks), 'pid'), 'utf8').trim()).toBe('1');
    expect(existsSync(join(input.temp, 'competitor-took-lock'))).toBe(true);
  });

  it('EXIT trap releases this run\'s own lock when the build fails', () => {
    const input = fixture('exit 1');
    const result = run(input);
    expect(result.status).not.toBe(0);
    expect(lockDirs(input.temp), 'own lock is removed on exit').toHaveLength(0);
  });
});
