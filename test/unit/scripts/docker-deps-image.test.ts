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

  it('stops at once on a lock whose owner process has ended, names the removal, and removes nothing', () => {
    const input = fixture();
    const { lock } = heldLock(input, `${ENDED_PID}\n`);

    // A long wait bound: the stale verdict, not the bound, ends the run.
    const result = resolveImage(input, { GIT_WARP_DEPS_LOCK_WAIT: '600' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`The dependency image lock ${lock} is stale: its owner process ${ENDED_PID} has ended.\n`);
    expect(result.stderr).toContain(`remove it with: rm -r '${lock}'`);
    expect(readFileSync(join(lock, 'owner'), 'utf8')).toBe(`${ENDED_PID}\n`);
    expect(builds(input)).toHaveLength(1);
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

  it('waits on a fresh lock with no owner, and stops at once on an old one, removing nothing', () => {
    const fresh = fixture();
    const { lock: freshLock } = heldLock(fresh, null);
    const waiting = resolveImage(fresh, { GIT_WARP_DEPS_LOCK_WAIT: '0' });
    expect(waiting.status).toBe(1);
    expect(waiting.stderr).toContain('Timed out after 0s');
    expect(existsSync(freshLock)).toBe(true);

    const old = fixture();
    const { lock } = heldLock(old, null);
    const longAgo = new Date(0);
    utimesSync(lock, longAgo, longAgo);
    const result = resolveImage(old, { GIT_WARP_DEPS_LOCK_WAIT: '600' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`The dependency image lock ${lock} is stale: it has had no owner for over 1 minute.\n`);
    expect(result.stderr).toContain(`remove it with: rm -r '${lock}'`);
    expect(existsSync(lock)).toBe(true);
    expect(readdirSync(lock)).toEqual([]);
    expect(builds(old)).toHaveLength(1);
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

  it('does not call a lock stale when its owner released it and a live job locked in between', async () => {
    const input = fixture();
    const { lock } = heldLock(input, `${ENDED_PID}\n`);
    // The waiter pauses right after its first stale verdict (the ps liveness probe). Meanwhile
    // the ended owner's lock is released and a live job locks: the second read must see it.
    const gate = join(input.directory, 'ps-gate');
    writeFileSync(join(input.commands, 'ps'), `#!${shell}
echo 'waiter paused after its stale verdict' >&3
for ((i = 0; i < 400; i++)); do [[ -e "${gate}" ]] && break; sleep 0.05; done
exit 1
`);
    chmodSync(join(input.commands, 'ps'), 0o755);
    let announcePause: () => void = () => undefined;
    const paused = new Promise<void>((reached) => { announcePause = reached; });
    const waiter = new Promise<{ status: number | null; stderr: string }>((done) => {
      const child = spawn(shell, [join(input.root, 'scripts/DockerDepsImage.sh')], {
        env: environment(input, { GIT_WARP_DEPS_LOCK_WAIT: '0' }),
        stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
      child.stdio[3]?.on('data', () => { announcePause(); });
      child.on('close', (status) => { announcePause(); done({ status, stderr }); });
    });
    await paused;
    rmSync(lock, { recursive: true });
    mkdirSync(lock);
    writeFileSync(join(lock, 'owner'), `${process.pid}\n`);
    writeFileSync(gate, '');

    const result = await waiter;
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain('is stale');
    expect(result.stderr).toContain('Timed out after 0s');
    expect(readFileSync(join(lock, 'owner'), 'utf8')).toBe(`${process.pid}\n`);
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
