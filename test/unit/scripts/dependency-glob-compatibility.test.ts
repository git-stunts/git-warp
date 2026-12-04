import { spawnSync, type SpawnSyncOptionsWithBufferEncoding } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeFileTrace } from '@vercel/nft';
import { ESLint } from 'eslint';
import { expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const CHILD_TIMEOUT_MS = 15_000;
const CHILD_OUTPUT_BYTES = 64 * 1024;
const CHILD_HEAP_MIB = 96;
// One typed ESLint program build takes about 7 s in an idle container; this bound
// is about 9 times that, so it leaves room for host load and still stops a hang.
const ESLINT_CASE_TIMEOUT_MS = 60_000;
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

it('keeps the actual ESLint policy active for included files and excludes generated files', async () => {
  // One in-process ESLint instance loads the configuration once and builds the
  // typed program once, so host load cannot push four process startups past a
  // per-child limit. A real hang still fails at the Vitest test timeout.
  const eslint = new ESLint({ cwd: REPO_ROOT });
  const lint = async (text: string, file: string): Promise<ESLint.LintResult[]> => eslint.lintText(text, { filePath: join(REPO_ROOT, file), warnIgnored: false });
  const describeMessages = (results: ESLint.LintResult[]): string => results.flatMap((result) => result.messages).map((message) => `${message.ruleId ?? 'fatal'}: ${message.message}`).join('\n');
  const valid = await lint('export const value = 1;\n', 'test/glob-probe.js');
  expect(valid).toHaveLength(1);
  expect(valid[0]?.errorCount, describeMessages(valid)).toBe(0);
  const typed = await lint('export function identity(value: number): number { return value; }\n', 'test/unit/scripts/dependency-glob-compatibility.test.ts');
  expect(typed).toHaveLength(1);
  expect(typed[0]?.errorCount, describeMessages(typed)).toBe(0);
  const invalid = await lint('const unused = 1;\n', 'test/glob-probe.js');
  expect(invalid).toHaveLength(1);
  expect(invalid[0]?.errorCount).toBeGreaterThan(0);
  expect(describeMessages(invalid)).toContain('no-unused-vars');
  expect(await eslint.isPathIgnored(join(REPO_ROOT, 'dist/glob-probe.js'))).toBe(true);
  expect(await lint('const unused = 1;\n', 'dist/glob-probe.js')).toEqual([]);
}, ESLINT_CASE_TIMEOUT_MS);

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
