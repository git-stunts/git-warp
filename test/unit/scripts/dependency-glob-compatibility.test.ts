import { spawnSync, type SpawnSyncOptionsWithBufferEncoding } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeFileTrace } from '@vercel/nft';
import { expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const CHILD_TIMEOUT_MS = 15_000;
const CHILD_OUTPUT_BYTES = 64 * 1024;
const CHILD_HEAP_MIB = 96;
// The ESLint probe takes about 7 s in an idle container and took 35 s while a
// full coverage run shared the host. Up to three heavy jobs can share it, so
// this bound leaves room for more load than that and still kills a hang.
const ESLINT_PROBE_TIMEOUT_MS = 120_000;
// Vitest waits this much longer than the child bound, so the probe's own
// timeout message is the one that a hang reports.
const ESLINT_PROBE_REPORT_MARGIN_MS = 10_000;
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const childLimits = { timeout: CHILD_TIMEOUT_MS, maxBuffer: CHILD_OUTPUT_BYTES, killSignal: 'SIGKILL' } satisfies SpawnSyncOptionsWithBufferEncoding;

it('bounds pattern amplification and preserves matching at each overridden caller', () => {
  const fixture = fileURLToPath(new URL('../../fixtures/minimatch-security-probe.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [`--max-old-space-size=${CHILD_HEAP_MIB}`, fixture], childLimits);
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr.toString()).toBe(0);
  expect(result.stdout.toString()).toContain('caller matching and expansion bounds passed');
});

it('stops filesystem traversal when the tracing dependency receives cancellation', () => {
  const fixture = fileURLToPath(new URL('../../fixtures/glob-abort-security-probe.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [`--max-old-space-size=${CHILD_HEAP_MIB}`, fixture], childLimits);
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr.toString()).toBe(0);
  expect(result.stdout.toString()).toContain('glob cancellation stopped traversal');
});

it('keeps the actual ESLint policy active for included files and excludes generated files', () => {
  // One child lints all four inputs, so the configuration loads once and the
  // typed program builds once. SIGKILL at the bound stops a hang, which an
  // in-process synchronous build would hide from the Vitest timer.
  const fixture = fileURLToPath(new URL('../../fixtures/eslint-policy-probe.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [fixture], { ...childLimits, timeout: ESLINT_PROBE_TIMEOUT_MS, cwd: REPO_ROOT });
  const killedAtBound = result.error !== undefined && 'code' in result.error && result.error.code === 'ETIMEDOUT';
  expect(killedAtBound, `ESLint probe exceeded ${ESLINT_PROBE_TIMEOUT_MS} ms and was killed with ${String(result.signal)}`).toBe(false);
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr.toString()).toBe(0);
  const stdout = result.stdout.toString();
  expect(JSON.parse(stdout), stdout).toEqual({
    valid: { results: 1, errors: 0, messages: expect.not.arrayContaining([expect.stringMatching(/^error /)]) },
    typed: { results: 1, errors: 0, messages: expect.not.arrayContaining([expect.stringMatching(/^error /)]) },
    invalid: { results: 1, errors: expect.any(Number), messages: expect.arrayContaining([expect.stringMatching(/^error (\S+\/)?no-unused-vars: /)]) },
    ignoredPath: true,
    ignored: { results: 0, errors: 0, messages: [] },
  });
}, ESLINT_PROBE_TIMEOUT_MS + ESLINT_PROBE_REPORT_MARGIN_MS);

it('preserves Markdown CLI globs and exclusion rules', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'markdown-glob-'));
  const cli = join(dirname(require.resolve('markdownlint-cli/package.json')), 'markdownlint.js');
  try {
    await mkdir(join(directory, 'ignored'));
    await writeFile(join(directory, 'kept.md'), '# Heading\n');
    await writeFile(join(directory, 'ignored', 'bad.md'), '#Missing space\n');
    const accepted = spawnSync(process.execPath, [cli, '**/*.md', '--ignore', 'ignored/**'], { ...childLimits, cwd: directory });
    expect(accepted.error).toBeUndefined();
    expect(accepted.status, accepted.stderr.toString()).toBe(0);
    const rejected = spawnSync(process.execPath, [cli, '**/*.md'], { ...childLimits, cwd: directory });
    expect(rejected.error).toBeUndefined();
    expect(rejected.status).toBe(1);
    expect(rejected.stderr.toString()).toContain('bad.md');
    expect(rejected.stderr.toString()).toContain('MD018');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('retains dynamically selected assets through the actual package tracer', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'nft-glob-'));
  try {
    await mkdir(join(directory, 'assets'));
    await writeFile(join(directory, 'package.json'), '{"type":"commonjs"}\n');
    await writeFile(join(directory, 'entry.js'), "const fs = require('node:fs'); const path = require('node:path'); module.exports = fs.readFileSync(path.join(__dirname, 'assets', process.env.ASSET + '.txt'), 'utf8');\n");
    await writeFile(join(directory, 'assets', 'first.txt'), 'first');
    await writeFile(join(directory, 'assets', 'second.txt'), 'second');
    await writeFile(join(directory, 'unrelated.txt'), 'excluded');
    const traced = await nodeFileTrace([join(directory, 'entry.js')], { base: directory });
    expect([...traced.warnings]).toEqual([]);
    expect([...traced.fileList].sort()).toEqual(['assets/first.txt', 'assets/second.txt', 'entry.js', 'package.json']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
