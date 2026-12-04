import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
    const tag = resolveImage(input).stdout.trim();
    rmSync(join(input.images, tag));
    const lock = join(input.directory, `git-warp-deps-${tag.split(':')[1] ?? ''}.lock`);
    mkdirSync(lock);
    writeFileSync(join(lock, 'owner'), `${process.pid}\n`);

    const result = resolveImage(input, { GIT_WARP_DEPS_LOCK_WAIT: '1' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Timed out after 1s waiting for the dependency image lock');
    expect(builds(input)).toHaveLength(1);
    expect(existsSync(lock)).toBe(true);
  });

  it('never deletes an image', () => {
    const input = fixture();
    resolveImage(input);
    resolveImage(input);
    const operations = readFileSync(input.trace, 'utf8');
    expect(operations).not.toMatch(/\b(rmi|image rm|image prune|--rmi)\b/u);
  });
});
