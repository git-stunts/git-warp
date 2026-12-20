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

function run(input: ReturnType<typeof fixture>) {
  return spawnSync(shell, [join(input.root, 'scripts/RunDockerTestContainer.sh'), '0', '0', '1', 'none', '--', 'true'], {
    encoding: 'utf8',
    timeout: 20000,
    cwd: input.root,
    env: { PATH: [input.commands, dirname(process.execPath), dirname(shell), '/usr/bin', '/bin'].join(delimiter), TMPDIR: input.temp },
  });
}

function lockDirs(temp: string) {
  return execFileSync('sh', ['-c', `ls -d "${temp}"/git-warp-deps-*.lock 2>/dev/null || true`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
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
    expect(readFileSync(join(locks[0], 'pid'), 'utf8').trim()).toBe('999999');
  });

  it('does not remove a lock that another run took over while this run was building', () => {
    const input = fixture('exit 1 # takeover');
    const result = run(input);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const locks = lockDirs(input.temp);
    expect(locks, 'lock taken over by another run must survive this run').toHaveLength(1);
    expect(readFileSync(join(locks[0], 'pid'), 'utf8').trim()).toBe('1');
    expect(existsSync(join(locks[0], 'pid'))).toBe(true);
  });
});
