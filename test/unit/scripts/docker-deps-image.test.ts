import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEPS_INPUTS, seedDockerRunner } from '../../helpers/DockerRunnerFixture.ts';

// Size: medium. Actual DockerDepsImage.sh, controlled `docker`.
// Oracle: one shared image per dependency-content hash, built once, never deleted.

const shell = execFileSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim();
const fixtures: string[] = [];
const ENDED_PID = '2147483646';

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'warp deps image '));
  fixtures.push(directory);
  const root = join(directory, 'repository');
  const commands = join(directory, 'commands');
  const images = join(directory, 'images');
  for (const path of [root, commands, images]) mkdirSync(path, { recursive: true });
  seedDockerRunner(root);
  // patches/ is read from the index, like the test context.
  execFileSync('git', ['init', '-q', root]);
  execFileSync('git', ['-C', root, 'add', 'patches/README.md']);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/source.ts'), 'export const source = 1;\n');
  // The controlled docker keeps one file per built image, and logs each build's
  // context listing. A build waits for $BUILD_GATE, so a test can hold it open.
  const docker = join(commands, 'docker');
  writeFileSync(docker, `#!${shell}
set -euo pipefail
echo "$*" >> "$TRACE"
case "$1" in
  image)
    [[ "$2" == inspect ]] || exit 94
    [[ -f "$IMAGES/$3" ]]
    ;;
  build)
    tag='' context=''
    while [[ "$#" -gt 1 ]]; do
      case "$2" in --tag) tag=$3; shift 2;; --target|--file) shift 2;; *) context=$2; shift;; esac
    done
    (cd "$context" && find . -type f | sort) > "$IMAGES/$tag.context"
    cp "$context/package-lock.json" "$IMAGES/$tag.lockfile"
    while [[ -n "\${BUILD_GATE:-}" && ! -f "$BUILD_GATE" ]]; do sleep 0.05; done
    touch "$IMAGES/$tag"
    ;;
  *) echo "Unexpected docker operation: $*" >&2; exit 93;;
esac
`);
  chmodSync(docker, 0o755);
  return { directory, root, commands, images, trace: join(directory, 'trace') };
}

type Fixture = ReturnType<typeof fixture>;

function environment(input: Fixture, extra: Record<string, string> = {}) {
  return {
    PATH: [input.commands, dirname(process.execPath), dirname(shell), '/usr/bin', '/bin'].join(delimiter),
    TRACE: input.trace, IMAGES: input.images, GIT_WARP_DEPS_LOCK_DIR: input.directory, ...extra,
  };
}

function resolveImage(input: Fixture, extra: Record<string, string> = {}) {
  return spawnSync(shell, [join(input.root, 'scripts/DockerDepsImage.sh')],
    { encoding: 'utf8', timeout: 15000, env: environment(input, extra) });
}

/** Builds once to learn the tag, forgets the image, then holds its lock with the given owner text (null: no owner file). */
function heldLock(input: Fixture, owner: string | null): { lock: string; tag: string } {
  const tag = resolveImage(input).stdout.trim();
  rmSync(join(input.images, tag));
  const lock = join(input.directory, `git-warp-deps-${tag.split(':')[1] ?? ''}.lock`);
  mkdirSync(lock);
  if (owner !== null) writeFileSync(join(lock, 'owner'), owner);
  return { lock, tag };
}

function builds(input: Fixture): string[] {
  if (!existsSync(input.trace)) return [];
  return readFileSync(input.trace, 'utf8').trim().split('\n').filter((line) => line.startsWith('build '));
}

afterEach(() => {
  for (const directory of fixtures.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('shared Docker dependency image', () => {
  it('builds the deps target once from the dependency inputs only, then reuses it', () => {
    const input = fixture();
    const first = resolveImage(input);
    expect(first.status, first.stderr).toBe(0);
    const tag = first.stdout.trim();
    expect(tag).toMatch(/^git-warp-deps:[0-9a-f]{16}$/u);
    expect(builds(input)).toHaveLength(1);
    expect(builds(input)[0]).toContain('--target deps');
    const context = readFileSync(join(input.images, `${tag}.context`), 'utf8').trim().split('\n');
    expect(context).toEqual([...DEPS_INPUTS].map((path) => `./${path}`).sort());

    const second = resolveImage(input);
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout.trim()).toBe(tag);
    expect(builds(input)).toHaveLength(1);
  });

  it('keeps the tag when project source changes and selects a new one when a dependency input changes', () => {
    const input = fixture();
    const tag = resolveImage(input).stdout.trim();
    writeFileSync(join(input.root, 'src/source.ts'), 'export const source = 2;\n');
    writeFileSync(join(input.root, 'scripts/OtherTool.ts'), 'export {};\n');
    expect(resolveImage(input).stdout.trim()).toBe(tag);
    // An untracked patch stays out of the hash (and so out of the image) until it is staged.
    writeFileSync(join(input.root, 'patches/local.patch'), 'untracked\n');
    expect(resolveImage(input).stdout.trim()).toBe(tag);
    execFileSync('git', ['-C', input.root, 'add', 'patches/local.patch']);
    const staged = resolveImage(input).stdout.trim();
    expect(staged).not.toBe(tag);
    expect(readFileSync(join(input.images, `${staged}.context`), 'utf8')).toContain('./patches/local.patch');

    for (const path of ['package-lock.json', 'patches/README.md', 'docker/Dockerfile.node22-slim',
      'test/fixtures/v20-reader/package.json', 'scripts/setup-hooks.ts']) {
      const changed = fixture();
      writeFileSync(join(changed.root, path), 'changed content\n');
      expect(resolveImage(changed).stdout.trim(), path).not.toBe(tag);
    }
  });

  it('lets concurrent jobs wait for one build instead of racing', async () => {
    const input = fixture();
    const gate = join(input.directory, 'release-build');
    // The lock holder announces its build on stderr; the gate holds that build open
    // until all three jobs are running, so the other two must wait on the lock.
    let announceBuild: () => void = () => undefined;
    const buildStarted = new Promise<void>((started) => { announceBuild = started; });
    const jobs = [0, 1, 2].map(() => new Promise<{ status: number | null; stdout: string }>((done) => {
      const child = spawn(shell, [join(input.root, 'scripts/DockerDepsImage.sh')],
        { env: environment(input, { BUILD_GATE: gate }) });
      let stdout = '';
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on('data', (chunk: Buffer) => {
        if (chunk.toString().includes('Building shared dependency image')) announceBuild();
      });
      child.on('close', (status) => done({ status, stdout }));
    }));
    await buildStarted;
    writeFileSync(gate, '');
    const results = await Promise.all(jobs);

    expect(results.map((result) => result.status)).toEqual([0, 0, 0]);
    expect(new Set(results.map((result) => result.stdout.trim())).size).toBe(1);
    expect(builds(input)).toHaveLength(1);
    expect(readdirSync(input.directory).filter((name) => name.endsWith('.lock'))).toEqual([]);
  });

  it('takes over a lock whose owner process has ended', () => {
    const input = fixture();
    const probe = resolveImage(input, { BUILD_GATE: '' });
    const tag = probe.stdout.trim();
    rmSync(join(input.images, tag));
    const lock = join(input.directory, `git-warp-deps-${tag.split(':')[1] ?? ''}.lock`);
    mkdirSync(lock);
    writeFileSync(join(lock, 'owner'), `${ENDED_PID}\n`);

    const result = resolveImage(input);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain(`Took over the dependency image lock of ended process ${ENDED_PID}`);
    expect(existsSync(join(input.images, tag))).toBe(true);
    expect(existsSync(lock)).toBe(false);
  });

  it('stops waiting for a live lock after its bound and builds nothing', () => {
    const input = fixture();
    const { lock } = heldLock(input, `${process.pid}\n`);

    const result = resolveImage(input, { GIT_WARP_DEPS_LOCK_WAIT: '0' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Timed out after 0s waiting for the dependency image lock');
    expect(builds(input)).toHaveLength(1);
    expect(existsSync(lock)).toBe(true);
  });

  it('takes over a lock that never recorded an owner once it is old, and waits on a fresh one', () => {
    const fresh = fixture();
    const { lock: freshLock } = heldLock(fresh, null);
    const waiting = resolveImage(fresh, { GIT_WARP_DEPS_LOCK_WAIT: '0' });
    expect(waiting.status).toBe(1);
    expect(waiting.stderr).toContain('Timed out after 0s');
    expect(existsSync(freshLock)).toBe(true);

    const old = fixture();
    const { lock, tag } = heldLock(old, null);
    const longAgo = new Date(0);
    utimesSync(lock, longAgo, longAgo);
    const result = resolveImage(old, { GIT_WARP_DEPS_LOCK_WAIT: '0' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('Took over the dependency image lock of a creator that never recorded its owner');
    expect(existsSync(join(old.images, tag))).toBe(true);
    expect(existsSync(lock)).toBe(false);
  });

  it('keeps the wait bounded when a stale lock cannot be removed', () => {
    const input = fixture();
    const { lock } = heldLock(input, `${ENDED_PID}\n`);
    // Refuses to remove the lock only; other removals (the staged context) still work.
    const refusingRemove = join(input.commands, 'rm');
    writeFileSync(refusingRemove, `#!${shell}
for arg in "$@"; do [[ "$arg" == *.lock ]] && exit 1; done
exec /bin/rm "$@"
`);
    chmodSync(refusingRemove, 0o755);

    const result = resolveImage(input, { GIT_WARP_DEPS_LOCK_WAIT: '0' });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Timed out after 0s waiting for the dependency image lock');
    expect(existsSync(lock)).toBe(true);
    // The taker gives its takeover guard back, so the next taker is not blocked by it.
    expect(existsSync(`${lock}.takeover`)).toBe(false);
  });

  it('builds the tag from the bytes it hashed when an input changes while it waits', async () => {
    const input = fixture();
    const hashed = readFileSync(join(input.root, 'package-lock.json'), 'utf8');
    const { lock, tag } = heldLock(input, `${process.pid}\n`);
    rmSync(join(input.images, `${tag}.lockfile`));
    // The waiting run, not the holder, does the build: while it waits, the lockfile in its
    // worktree changes, then the holder exits without building and releases the lock.
    const waiter = await new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
      const child = spawn(shell, [join(input.root, 'scripts/DockerDepsImage.sh')],
        { env: environment(input, { GIT_WARP_DEPS_LOCK_WAIT: '20' }) });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
        if (stderr.includes('Waiting for another job') && existsSync(lock)) {
          writeFileSync(join(input.root, 'package-lock.json'), 'edited during the wait\n');
          rmSync(lock, { recursive: true });
        }
      });
      child.on('close', (status) => done({ status, stdout, stderr }));
    });

    expect(waiter.status, waiter.stderr).toBe(0);
    expect(waiter.stdout.trim()).toBe(tag);
    expect(builds(input)).toHaveLength(2);
    expect(readFileSync(join(input.images, `${tag}.lockfile`), 'utf8')).toBe(hashed);
  });

  it('never removes a live lock when two takers and a fresh creator race', async () => {
    const realFind = execFileSync('sh', ['-c', 'command -v find'], { encoding: 'utf8' }).trim();
    for (const creatorOwner of [null, `${process.pid}\n`]) {
      const input = fixture();
      const { lock } = heldLock(input, null);
      utimesSync(lock, new Date(0), new Date(0));
      // Taker B pauses right after its first stale verdict, before it acts on it.
      const gate = join(input.directory, 'find-gate');
      writeFileSync(join(input.commands, 'find'), `#!${shell}
status=0
out=$("${realFind}" "$@") || status=$?
if [[ -n "\${FIND_GATE:-}" && ! -e "$FIND_GATE.reached" ]]; then
  touch "$FIND_GATE.reached"
  # The script discards find's stderr, so the pause is announced on descriptor 3.
  echo 'taker paused after its stale verdict' >&3
  for ((i = 0; i < 400; i++)); do [[ -e "$FIND_GATE" ]] && break; sleep 0.05; done
fi
[[ -z "$out" ]] || printf '%s\\n' "$out"
exit "$status"
`);
      chmodSync(join(input.commands, 'find'), 0o755);
      let announcePause: () => void = () => undefined;
      const paused = new Promise<void>((reached) => { announcePause = reached; });
      const takerB = new Promise<{ status: number | null }>((done) => {
        const child = spawn(shell, [join(input.root, 'scripts/DockerDepsImage.sh')], {
          env: environment(input, { GIT_WARP_DEPS_LOCK_WAIT: '0', FIND_GATE: gate }),
          stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
        });
        child.stdio[3]?.on('data', () => { announcePause(); });
        child.on('close', (status) => { announcePause(); done({ status }); });
      });
      await paused;
      expect(existsSync(`${gate}.reached`)).toBe(true);

      // Taker A takes over the same stale lock, builds and releases.
      const takerA = resolveImage(input, { GIT_WARP_DEPS_LOCK_WAIT: '0' });
      expect(takerA.status, takerA.stderr).toBe(0);
      expect(takerA.stderr).toContain('Took over the dependency image lock');
      // A fresh creator takes the lock: before its owner write (null), or after it.
      mkdirSync(lock);
      if (creatorOwner !== null) writeFileSync(join(lock, 'owner'), creatorOwner);
      writeFileSync(gate, '');

      const resultB = await takerB;
      expect(resultB.status).toBe(1);
      expect(existsSync(lock)).toBe(true);
      expect(readdirSync(lock)).toEqual(creatorOwner === null ? [] : ['owner']);
      expect(builds(input)).toHaveLength(2);
    }
  });

  it('waits, bounded, while another taker holds the takeover guard', () => {
    const input = fixture();
    const { lock } = heldLock(input, `${ENDED_PID}\n`);
    // A taker that died while holding the guard leaves it behind.
    mkdirSync(`${lock}.takeover`);

    const result = resolveImage(input, { GIT_WARP_DEPS_LOCK_WAIT: '0' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Timed out after 0s waiting for the dependency image lock');
    expect(result.stderr).toContain(`${lock}.takeover`);
    expect(existsSync(lock)).toBe(true);
    expect(builds(input)).toHaveLength(1);
  });

  it('refuses a lock wait that is not a whole number of seconds and reads leading zeros as decimal', () => {
    const input = fixture();
    const refused = resolveImage(input, { GIT_WARP_DEPS_LOCK_WAIT: 'soon' });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('GIT_WARP_DEPS_LOCK_WAIT is not a whole number of seconds');
    expect(builds(input)).toHaveLength(0);

    // Bash arithmetic would read 08 as a bad octal number and stop the script.
    const decimal = resolveImage(input, { GIT_WARP_DEPS_LOCK_WAIT: '08' });
    expect(decimal.status, decimal.stderr).toBe(0);
    expect(builds(input)).toHaveLength(1);
  });

  it('never deletes an image', () => {
    const input = fixture();
    resolveImage(input);
    resolveImage(input);
    const operations = readFileSync(input.trace, 'utf8');
    expect(operations).not.toMatch(/\b(rmi|image rm|image prune|--rmi)\b/u);
  });
});
