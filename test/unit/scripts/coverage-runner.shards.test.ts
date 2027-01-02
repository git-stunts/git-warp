import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { COVERAGE_TEST_WEIGHTS } from '../../../scripts/test-shards/CoverageTestWeights.ts';

// Oracle: git-stunts/git-warp#1327. CI runs the coverage suite as shards and merges their
// blob reports in coverage-threshold. The merged report must equal a single-job report of
// the same tree, the merge must refuse an incomplete shard set, and the threshold applies to
// the merged report only.

const directories: string[] = [];
const runner = resolve('scripts/RunCoverageTests.ts');
const RUN_TIMEOUT = 80000;
const CASE_TIMEOUT = 300000;
const config = (lines: number): string => `import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { coverage: { include: ['src/**/*.ts'], thresholds: { lines: ${String(lines)}, autoUpdate: false } } } });
`;
const testOf = (name: string, assertion = 'toBeGreaterThan(0)'): string => `import { it, expect } from 'vitest';
import { ${name} } from '../../src/value.ts';
it('covers ${name}', () => expect(${name}()).${assertion});
`;

function fixture(lines = 0): string {
  const root = mkdtempSync(join(tmpdir(), 'coverage-shards-'));
  directories.push(root);
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'test/unit'), { recursive: true });
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir');
  writeFileSync(join(root, 'package.json'), '{ "type": "module" }');
  writeFileSync(join(root, 'vitest.config.ts'), config(lines));
  writeFileSync(join(root, 'src/value.ts'), ['one', 'two', 'three', 'four']
    .map((name, index) => `export function ${name}() {\n  return ${String(index + 1)};\n}\n`).join(''));
  for (const name of ['one', 'two', 'three']) writeFileSync(join(root, `test/unit/${name}.test.ts`), testOf(name));
  return root;
}

function run(root: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [runner, ...args], { cwd: root, encoding: 'utf8', timeout: RUN_TIMEOUT });
  return { status: result.status, output: result.stdout + result.stderr };
}

function mergeThroughShell(root: string, inputs: 'local' | 'copy' = 'local') {
  const scripts = join(root, 'scripts');
  mkdirSync(scripts);
  copyFileSync(resolve('scripts/run-coverage-merge.sh'), join(scripts, 'run-coverage-merge.sh'));
  if (inputs === 'local') {
    for (const name of ['run-in-docker.sh', 'RequireDockerTests.ts', 'RunCoverageTests.ts']) {
      symlinkSync(resolve('scripts', name), join(scripts, name));
    }
  } else {
    // Copy only declared inputs and keep Vitest's checkout path stable across shard and merge.
    symlinkSync(runner, join(scripts, 'RunCoverageTests.ts'));
    writeFileSync(join(scripts, 'run-in-docker.sh'), `set -euo pipefail
mkdir coverage-imports
while [[ "$1" == --import-file ]]; do
  cp "$2" "coverage-imports/$(basename "$2")"
  shift 2
done
[[ "$1" == --export-directory && "$2" == coverage && "$3" == -- ]]
shift 3
mv coverage-shards coverage-original
mv coverage-imports coverage-shards
exec "$@"
`);
  }
  const result = spawnSync('bash', ['scripts/run-coverage-merge.sh', '2'], {
    cwd: root, encoding: 'utf8', timeout: RUN_TIMEOUT,
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

function shardAll(root: string): void {
  for (const shard of ['1/2', '2/2']) {
    const result = run(root, 'shard', shard);
    expect(result.status, result.output).toBe(0);
  }
}

/** The report text without the generation timestamps. */
function report(root: string, file: string): string {
  return readFileSync(join(root, 'coverage', file), 'utf8').replace(/\b(?:generated|timestamp)="\d+"/gu, '');
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('sharded coverage runs', () => {
  it('merges the shard blobs into the report a single job writes', () => {
    const root = fixture();
    const single = run(root, 'report');
    expect(single.status, single.output).toBe(0);
    const expected = { clover: report(root, 'clover.xml'), ranges: report(root, 'coverage-final.json'), summary: report(root, 'coverage-summary.json') };
    rmSync(join(root, 'coverage'), { recursive: true, force: true });

    const first = run(root, 'shard', '1/2');
    const second = run(root, 'shard', '2/2');
    const merged = mergeThroughShell(root);

    expect(first.output).toContain('instrumented workers=2; processing concurrency=4');
    expect(first.output).toMatch(/^test-memory: peak \d+\.\d\d GiB of /mu);
    expect(first.output).toContain('shard 1/2 complete (2 of 3 files); zero errors; blob coverage-shards/blob-1-2.json');
    expect(second.output).toContain('shard 2/2 complete (1 of 3 files); zero errors; blob coverage-shards/blob-2-2.json');
    expect(merged.status, merged.output).toBe(0);
    expect(merged.output).toContain('coverage-tests: merged 2 shards; complete (3 files); zero errors');
    expect(merged.output).toContain('coverage-tests: reporting only; coverage ratchet unchanged');
    expect(report(root, 'clover.xml')).toBe(expected.clover);
    expect(JSON.parse(report(root, 'coverage-final.json'))).toEqual(JSON.parse(expected.ranges));
    expect(report(root, 'coverage-summary.json')).toBe(expected.summary);
    expect(JSON.parse(expected.summary).total.lines.pct).toBeGreaterThan(0);
    expect(JSON.parse(expected.summary).total.lines.pct).toBeLessThan(100);
  }, CASE_TIMEOUT);

  // Oracle: git-stunts/git-warp#1662. The merge runs no test, so CI merges in a plain Node.js container that gets
  // the checked-out tree, its installed dependencies and the shard reports, all below /app as in the test image.
  // The `docker` of this test records each command, unpacks the copied tree and hands back the report.
  it('merges in a plain container without the test image, from the installed dependencies', () => {
    const root = fixture();
    const scripts = join(root, 'scripts');
    mkdirSync(scripts);
    copyFileSync(resolve('scripts/run-coverage-merge.sh'), join(scripts, 'run-coverage-merge.sh'));
    for (const directory of ['bin', 'container', 'coverage-shards']) mkdirSync(join(root, directory));
    for (const shard of ['1', '2']) writeFileSync(join(root, `coverage-shards/blob-${shard}-2.json`), shard);
    writeFileSync(join(root, 'bin/docker'), `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "$ROOT_UNDER_TEST/docker.log"
case "$1" in
  create) echo merge-container ;;
  exec)
    case "$2 $3" in
      '--interactive merge-container') tar -C "$ROOT_UNDER_TEST/container" -xf - ;;
      'merge-container node') mkdir "$ROOT_UNDER_TEST/container/coverage"; exit "$MERGE_STATUS" ;;
      'merge-container tar') tar -C "$ROOT_UNDER_TEST/container" -cf - coverage ;;
    esac ;;
esac
`, { mode: 0o755 });
    spawnSync('git', ['init', '-q'], { cwd: root });
    spawnSync('git', ['add', 'src', 'test', 'package.json', 'vitest.config.ts', 'scripts'], { cwd: root });
    const search = spawnSync('getconf', ['PATH'], { encoding: 'utf8', timeout: RUN_TIMEOUT });
    expect(search.status, search.stderr).toBe(0);
    const merge = (status: string) => spawnSync('bash', ['scripts/run-coverage-merge.sh', '2', '--installed-dependencies'], {
      cwd: root, encoding: 'utf8', timeout: RUN_TIMEOUT,
      env: { PATH: `${join(root, 'bin')}:${dirname(process.execPath)}:${search.stdout.trim()}`, ROOT_UNDER_TEST: root, MERGE_STATUS: status, RUNNER_ENVIRONMENT: 'self-hosted' },
    });
    const log = () => readFileSync(join(root, 'docker.log'), 'utf8').trim().split('\n');

    const linked = merge('0');
    expect(linked.status).toBe(1);
    expect(linked.stderr).toContain('needs the node_modules directory that npm ci made');

    unlinkSync(join(root, 'node_modules'));
    mkdirSync(join(root, 'node_modules'));
    writeFileSync(join(root, 'node_modules/dependency.js'), '');
    const merged = merge('0');
    expect(merged.status, merged.stderr).toBe(0);
    expect(log()).toEqual([
      'create --init --workdir /app node:22-slim sleep infinity',
      'start merge-container',
      'exec --interactive merge-container tar --no-same-owner -C /app -xf -',
      'exec merge-container node scripts/RunCoverageTests.ts merge 2',
      'exec merge-container tar -C /app -cf - coverage',
      'rm --force merge-container',
    ]);
    for (const path of ['src/value.ts', 'test/unit/one.test.ts', 'node_modules/dependency.js', 'coverage-shards/blob-2-2.json']) {
      expect(existsSync(join(root, 'container', path)), path).toBe(true);
    }
    expect(existsSync(join(root, 'coverage'))).toBe(true);
    rmSync(join(root, 'container/coverage'), { recursive: true });

    // A failed merge fails the command, hands back no report and still removes the container.
    const failed = merge('1');
    expect(failed.status).toBe(1);
    expect(log().slice(-2)).toEqual(['exec merge-container node scripts/RunCoverageTests.ts merge 2', 'rm --force merge-container']);

    // The archive of the test container replaces the host's node_modules, which then can hold less.
    mkdirSync(join(root, '.test-container'));
    writeFileSync(join(root, '.test-container/dependencies.tar.zst'), 'archive');
    rmSync(join(root, 'node_modules'), { recursive: true });
    for (const directory of ['container', 'coverage', 'archived/node_modules']) mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(join(root, 'archived/node_modules/archived.js'), '');
    rmSync(join(root, 'container'), { recursive: true });
    mkdirSync(join(root, 'container'));
    writeFileSync(join(root, 'bin/zstd'), '#!/usr/bin/env bash\n[[ "$*" == "--decompress --stdout $ROOT_UNDER_TEST/.test-container/dependencies.tar.zst" ]]\ntar -C "$ROOT_UNDER_TEST/archived" -cf - .\n', { mode: 0o755 });
    const archived = merge('0');
    expect(archived.status, archived.stderr).toBe(0);
    for (const path of ['src/value.ts', 'node_modules/archived.js', 'coverage-shards/blob-2-2.json']) {
      expect(existsSync(join(root, 'container', path)), path).toBe(true);
    }
  }, CASE_TIMEOUT);

  it('refuses to merge an incomplete shard set', () => {
    const root = fixture();
    shardAll(root);
    rmSync(join(root, 'coverage-shards/blob-2-2.json'));

    const direct = run(root, 'merge', '2');
    const merged = mergeThroughShell(root);

    expect(direct.status).toBe(1);
    expect(direct.output).toContain('coverage-shards: incomplete shard set of 2; missing [blob-2-2.json], unexpected []');
    expect(merged.status).toBe(1);
    expect(merged.output).toContain('incomplete shard set of 2; missing coverage-shards/blob-2-2.json');
  }, CASE_TIMEOUT);

  it('refuses an unexpected hidden entry even when all expected shards can merge', () => {
    const root = fixture();
    shardAll(root);
    mkdirSync(join(root, 'coverage-shards/.previous'));

    const merged = mergeThroughShell(root, 'copy');

    expect(merged.status, merged.output).toBe(1);
    expect(merged.output).toContain('unexpected coverage-shards/.previous');
  }, CASE_TIMEOUT);

  it('identifies stale blobs from a different shard count before reporting missing shards', () => {
    const root = fixture();
    mkdirSync(join(root, 'coverage-shards'));
    writeFileSync(join(root, 'coverage-shards/blob-1-4.json'), '{}');

    const merged = mergeThroughShell(root);

    expect(merged.status, merged.output).toBe(1);
    expect(merged.output).toContain('unexpected coverage-shards/blob-1-4.json');
  }, CASE_TIMEOUT);

  it('applies the threshold to the merged report, not to the shards', () => {
    const root = fixture(100);
    shardAll(root);

    const merged = run(root, 'merge', '2');

    expect(merged.status).toBe(1);
    expect(merged.output).toContain('does not meet global threshold (100%)');
    expect(merged.output).toContain('coverage-tests: incomplete or failed merge; coverage ratchet unchanged');
  }, CASE_TIMEOUT);

  it('fails the shard that holds a failing test', () => {
    const root = fixture();
    writeFileSync(join(root, 'test/unit/three.test.ts'), testOf('three', 'toBe(0)'));

    const failing = run(root, 'shard', '2/2');

    expect(failing.status).toBe(1);
    expect(failing.output).toContain('coverage-tests: shard 2/2 incomplete or failed');
  }, CASE_TIMEOUT);

  // Oracle: scripts/test-shards/CoverageTestWeights.ts. The runner plans the shards from the
  // measured file weights, so the slowest file of the table gets one of the four workers
  // to itself, and seven files of the default weight share the other three. In path order each
  // shard would run 4 of the 8 files.
  it('plans the shards from the measured file weights', () => {
    const root = fixture();
    const [slowest] = [...COVERAGE_TEST_WEIGHTS.entries()]
      .filter(([path]) => path.startsWith('test/unit/'))
      .sort(([, a], [, b]) => b - a)
      .map(([path]) => join(root, path));
    if (slowest === undefined) throw new Error('the coverage weight table names no unit test file');
    mkdirSync(dirname(slowest), { recursive: true });
    writeFileSync(slowest, testOf('four').replace('../../src/value.ts', relative(dirname(slowest), join(root, 'src/value.ts'))));
    for (const name of ['five', 'six', 'seven', 'eight']) writeFileSync(join(root, `test/unit/${name}.test.ts`), testOf('one'));

    const first = run(root, 'shard', '1/2');

    expect(first.status, first.output).toBe(0);
    expect(first.output).toContain('shard 1/2 complete (3 of 8 files); zero errors; blob coverage-shards/blob-1-2.json');
  }, CASE_TIMEOUT);

  it('refuses an invalid shard or merge argument', () => {
    const root = fixture();

    expect(run(root, 'shard', '3/2').output).toContain('shard-selection: invalid shard 3/2');
    expect(run(root, 'merge', 'all').output).toContain('expected a positive shard count');
  }, CASE_TIMEOUT);
});
