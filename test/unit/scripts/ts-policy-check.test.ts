import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { PolicyFence } from '../../../scripts/type-policy/PolicyFence.ts';
import { PolicyInputError } from '../../../scripts/type-policy/PolicyInputError.ts';
import {
  checkSourceFiles,
  findDeclarationAnyViolations,
  isMainModule,
  isPolicySourceFile,
  isTypeScriptSourceFile,
  runPolicyCheck,
  runPolicyCli,
  stripInlineComments,
} from '../../../scripts/ts-policy-check.ts';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const repoPolicyScript = join(repoRoot, 'scripts', 'ts-policy-check.ts');
const repoFenceFile = join(repoRoot, 'contracts', 'any-fence.json');
const POLICY_TIMEOUT_MS = 30_000;

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const directory = tempDirs.pop();
    if (directory !== undefined) {
      rmSync(directory, { force: true, recursive: true });
    }
  }
});

type FixtureFile = {
  readonly path: string;
  readonly content: string;
};

function createPolicyFixture(files: readonly FixtureFile[]): string {
  const root = mkdtempSync(join(tmpdir(), 'git-warp-ts-policy-'));
  tempDirs.push(root);

  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'contracts'), { recursive: true });
  copyFileSync(repoPolicyScript, join(root, 'scripts', 'ts-policy-check.ts'));
  // A symlinked directory is importable but not walked, so fixtures count only their own files.
  symlinkSync(join(repoRoot, 'scripts', 'type-policy'), join(root, 'scripts', 'type-policy'));
  copyFileSync(repoFenceFile, join(root, 'contracts', 'any-fence.json'));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}\n', 'utf8');

  for (const file of files) {
    const target = join(root, file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content, 'utf8');
  }

  return root;
}

function runPolicyScript(root: string): {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
} {
  const result = spawnSync(process.execPath, [join(root, 'scripts', 'ts-policy-check.ts')], {
    cwd: root,
    encoding: 'utf8',
    timeout: POLICY_TIMEOUT_MS,
  });

  expect(result.error).toBeUndefined();

  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

describe('stripInlineComments', () => {
  it('removes trailing double-slash comments', () => {
    expect(stripInlineComments('export type Safe = string; // any in comment')).toBe('export type Safe = string; ');
  });

  it('removes same-line block comments', () => {
    expect(stripInlineComments('export type Safe = string; /* any in comment */')).toBe('export type Safe = string; ');
  });
});

describe('findDeclarationAnyViolations', () => {
  it('ignores any that only appears in trailing comments', () => {
    const src = `
      export type SafeAlias = string; // any
      export type AlsoSafe = string; /* any */
    `;

    expect(findDeclarationAnyViolations(src, 'fixture.d.ts')).toEqual([]);
  });

  it('reports any in actual declaration code even with trailing comments', () => {
    const src = `
      export type UnsafeAlias = any; // still unsafe
      export interface UnsafeShape { value: any; /* still unsafe */ }
    `;

    expect(findDeclarationAnyViolations(src, 'fixture.d.ts')).toEqual([
      "fixture.d.ts:2: 'any' in type declaration",
      "fixture.d.ts:3: 'any' in type declaration",
    ]);
  });

  it('ignores block-comment lines entirely', () => {
    const src = `
      /**
       * any inside doc comment should not count
       */
      export interface SafeShape {
        value: string;
      }
    `;

    expect(findDeclarationAnyViolations(src, 'fixture.d.ts')).toEqual([]);
  });
});

describe('scripts/ts-policy-check.ts source selection', () => {
  it('reports a non-zero wildcard count on a .ts fixture with a ratcheted JSDoc violation', () => {
    const root = createPolicyFixture([
      {
        path: 'src/violation.ts',
        content: [
          '/** @param {any} value */',
          'export function echo(value: string): string {',
          '  return value;',
          '}',
          '',
        ].join('\n'),
      },
    ]);

    const run = runPolicyScript(root);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('RATCHET BREACH');
    expect(run.stderr).toContain('Current count : 1');
    expect(run.stderr).toContain("src/violation.ts:1: 'any' in JSDoc type");
  });

  it('reports hard violations across .ts, .mts, and .cts files in src/, bin/, and scripts/', () => {
    const root = createPolicyFixture([
      {
        path: 'src/hard.ts',
        content: `${'// @ts'}${'-ignore'}\nexport const a = 1;\n`,
      },
      {
        path: 'bin/hard.mts',
        content: `export const schema = ${'z.'}${'any()'};\n`,
      },
      {
        path: 'scripts/hard.cts',
        content: `${'// TODO('}${'ts-cleanup)'}\nexport const b = 2;\n`,
      },
    ]);

    const run = runPolicyScript(root);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('src/hard.ts:1:');
    expect(run.stderr).toContain('bin/hard.mts:1:');
    expect(run.stderr).toContain('scripts/hard.cts:1:');
    expect(run.stderr).toContain('3 violation(s). Fix ALL.');
  });

  it('still detects ratcheted violations in .mjs and .cjs files', () => {
    const root = createPolicyFixture([
      {
        path: 'scripts/legacy.mjs',
        content: '/** @param {*} value */\nexport function legacy(value) { return value; }\n',
      },
      {
        path: 'bin/legacy.cjs',
        content: '/** @returns {Record<string, *>} */\nexports.get = () => ({});\n',
      },
    ]);

    const run = runPolicyScript(root);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('Current count : 2');
    expect(run.stderr).toContain('scripts/legacy.mjs:1: bare {star} in JSDoc type');
    expect(run.stderr).toContain('bin/legacy.cjs:1: embedded star in JSDoc generic');
  });

  it('passes clean .ts and .mjs fixtures while reporting the scanned file count', () => {
    const root = createPolicyFixture([
      {
        path: 'src/clean.ts',
        content: 'export const answer: number = 42;\n',
      },
      {
        path: 'scripts/clean.mjs',
        content: 'export const ok = true;\n',
      },
    ]);

    const run = runPolicyScript(root);

    expect(run.status).toBe(0);
    expect(run.stdout).toContain('IRONCLAD M9 — scanned 2 source file(s) (1 TypeScript).');
    expect(run.stdout).toContain('IRONCLAD M9 — ratchet: 0/0 wildcards (holding)');
    expect(run.stdout).toContain('IRONCLAD M9 — type policy gate passed.');
  });

  it('classifies TypeScript and JavaScript source extensions in-process', () => {
    expect(isPolicySourceFile('a.ts')).toBe(true);
    expect(isPolicySourceFile('a.mts')).toBe(true);
    expect(isPolicySourceFile('a.cts')).toBe(true);
    expect(isPolicySourceFile('a.js')).toBe(true);
    expect(isPolicySourceFile('a.mjs')).toBe(true);
    expect(isPolicySourceFile('a.cjs')).toBe(true);
    expect(isPolicySourceFile('README.md')).toBe(false);
    expect(isTypeScriptSourceFile('a.ts')).toBe(true);
    expect(isTypeScriptSourceFile('a.mts')).toBe(true);
    expect(isTypeScriptSourceFile('a.cts')).toBe(true);
    expect(isTypeScriptSourceFile('a.mjs')).toBe(false);
  });

  it('scans nested fixtures and reports exact counts in-process', async () => {
    const root = createPolicyFixture([
      {
        path: 'src/nested/violation.ts',
        content: [
          `${'// @ts'}${'-ignore'}`,
          `export const s = ${'z.'}${'any()'};`,
          `${'// TODO('}${'ts-cleanup)'}`,
          '/** @param {any} a */',
          '/** @param {*} b */',
          '/** @returns {Record<string, *>} */',
          'export function f(a: string, b: string): Record<string, string> { return { a, b }; }',
          '',
        ].join('\n'),
      },
      {
        path: 'src/nested/ignored.md',
        content: '/** @param {any} ignored */\n',
      },
      {
        path: 'scripts/clean.mjs',
        content: 'export const ok = true;\n',
      },
    ]);

    const scan = await checkSourceFiles(root);
    expect(scan.scannedFiles).toBe(2);
    expect(scan.tsFiles).toBe(1);
    expect(scan.ruleCounts).toEqual({
      tsIgnore: 1,
      zodAny: 1,
      todoCleanup: 1,
      jsdocAny: 1,
      jsdocBareStar: 1,
      jsdocEmbeddedStar: 1,
    });

    const failingRun = await runPolicyCheck(root);
    expect(failingRun.exitCode).toBe(1);
    expect(failingRun.stderr.join('\n')).toContain('HARD violations');
    expect(failingRun.stderr.join('\n')).toContain('RATCHET BREACH');
  });

  it('handles clean, reduced-ratchet, missing-fence, and declaration scans in-process', async () => {
    const cleanRoot = createPolicyFixture([
      { path: 'src/clean.ts', content: 'export const ok = true;\n' },
      { path: 'index.d.ts', content: 'export declare const ok: boolean;\n' },
    ]);
    const cleanRun = await runPolicyCheck(cleanRoot);
    expect(cleanRun.exitCode).toBe(0);
    expect(cleanRun.scannedFiles).toBe(1);
    expect(cleanRun.tsFiles).toBe(1);
    expect(cleanRun.dtsViolations).toEqual([]);
    expect(cleanRun.stdout.join('\n')).toContain('type policy gate passed.');

    const reducedRoot = createPolicyFixture([
      { path: 'src/clean.ts', content: 'export const ok = true;\n' },
      { path: 'contracts/any-fence.json', content: '{"wildcardCount": 2}\n' },
    ]);
    const reducedRun = await runPolicyCheck(reducedRoot);
    expect(reducedRun.exitCode).toBe(0);
    expect(reducedRun.stdout.join('\n')).toContain('reduced by 2');

    const noFenceRoot = createPolicyFixture([
      { path: 'src/clean.ts', content: 'export const ok = true;\n' },
    ]);
    rmSync(join(noFenceRoot, 'contracts', 'any-fence.json'));
    const noFenceRun = await runPolicyCheck(noFenceRoot);
    expect(noFenceRun.exitCode).toBe(0);
    expect(noFenceRun.stdout.join('\n')).toContain('no fence');
  });

  it('executes the CLI gate even when invoked through a symlinked directory path', () => {
    const root = createPolicyFixture([
      {
        path: 'src/symlink-violation.ts',
        content: '/** @param {any} value */\nexport const v = 1;\n',
      },
    ]);
    const linkParent = mkdtempSync(join(tmpdir(), 'git-warp-ts-policy-link-'));
    tempDirs.push(linkParent);
    const linkedRoot = join(linkParent, 'linked-repo');
    symlinkSync(root, linkedRoot);

    const run = runPolicyScript(linkedRoot);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('RATCHET BREACH');
    expect(run.stderr).toContain("src/symlink-violation.ts:1: 'any' in JSDoc type");
  });

  it('resolves isMainModule for direct, symlinked, unrelated, undefined, and missing paths', () => {
    const linkDir = mkdtempSync(join(tmpdir(), 'git-warp-ts-policy-main-'));
    tempDirs.push(linkDir);
    const symlinkScript = join(linkDir, 'ts-policy-link.ts');
    symlinkSync(repoPolicyScript, symlinkScript);

    expect(isMainModule(repoPolicyScript)).toBe(true);
    expect(isMainModule(symlinkScript)).toBe(true);
    expect(isMainModule(join(repoRoot, 'package.json'))).toBe(false);
    expect(isMainModule(undefined)).toBe(false);
    expect(isMainModule(join(linkDir, 'does-not-exist.ts'))).toBe(false);
  });

  it('writes stdout/stderr and returns exit codes through runPolicyCli', async () => {
    const cleanRoot = createPolicyFixture([
      { path: 'src/clean.ts', content: 'export const ok = true;\n' },
    ]);
    const cleanOut: string[] = [];
    const cleanErr: string[] = [];
    const cleanCode = await runPolicyCli(cleanRoot, {
      log: (line) => cleanOut.push(line),
      error: (line) => cleanErr.push(line),
    });
    expect(cleanCode).toBe(0);
    expect(cleanOut.join('\n')).toContain('type policy gate passed.');
    expect(cleanErr).toEqual([]);

    const failingRoot = createPolicyFixture([
      { path: 'src/bad.ts', content: '/** @param {any} v */\nexport const v = 1;\n' },
    ]);
    const failOut: string[] = [];
    const failErr: string[] = [];
    const failCode = await runPolicyCli(failingRoot, {
      log: (line) => failOut.push(line),
      error: (line) => failErr.push(line),
    });
    expect(failCode).toBe(1);
    expect(failErr.join('\n')).toContain('RATCHET BREACH');
  });

  it('throws a contextual error when contracts/any-fence.json is malformed JSON', async () => {
    const badFenceRoot = createPolicyFixture([
      { path: 'src/clean.ts', content: 'export const ok = true;\n' },
      { path: 'contracts/any-fence.json', content: '{malformed-json' },
    ]);

    await expect(runPolicyCheck(badFenceRoot)).rejects.toThrow('Failed to load');
  });
});

describe('scripts/ts-policy-check.ts refuses invalid inputs and incomplete scans', () => {
  const invalidFences: readonly (readonly [string, string])[] = [
    ['a missing ceiling', '{}'],
    ['a null document', 'null'],
    ['a string ceiling', '{"wildcardCount":"0"}'],
    ['a negative ceiling', '{"wildcardCount":-1}'],
    ['a fractional ceiling', '{"wildcardCount":0.5}'],
    ['a non-finite ceiling', '{"wildcardCount":1e400}'],
    ['malformed JSON', '{malformed-json'],
  ];

  it.each(invalidFences)('exits nonzero and names the fence file for %s', (_label, content) => {
    const root = createPolicyFixture([
      { path: 'src/clean.ts', content: 'export const ok = true;\n' },
      { path: 'contracts/any-fence.json', content: `${content}\n` },
    ]);

    const run = runPolicyScript(root);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('IRONCLAD M9 — cannot run the gate');
    expect(run.stderr).toContain(join('contracts', 'any-fence.json'));
    expect(run.stdout).not.toContain('type policy gate passed.');
  });

  it('exits nonzero and names a scan root that is not a directory', () => {
    const root = createPolicyFixture([{ path: 'src', content: 'not a directory\n' }]);

    const run = runPolicyScript(root);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('IRONCLAD M9 — cannot run the gate');
    expect(run.stderr).toContain(join(realpathSync(root), 'src'));
    expect(run.stdout).not.toContain('type policy gate passed.');
  });

  it('exits nonzero and names a declaration file whose existence check fails', () => {
    const root = createPolicyFixture([{ path: 'src/clean.ts', content: 'export const ok = true;\n' }]);
    symlinkSync('index.d.ts', join(root, 'index.d.ts'));

    const run = runPolicyScript(root);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('IRONCLAD M9 — cannot run the gate');
    expect(run.stderr).toContain(join(realpathSync(root), 'index.d.ts'));
    expect(run.stdout).not.toContain('type policy gate passed.');
  });

  const brokenInputs: readonly { readonly input: string; readonly path: string; readonly damage: (path: string) => void }[] = [
    { input: 'a scan root that is not a directory', path: 'src', damage: (path) => writeFileSync(path, 'not a directory\n') },
    { input: 'a listed source file that cannot be read', path: join('bin', 'lib.ts'), damage: (path) => symlinkSync('missing.ts', path) },
    { input: 'a declaration file whose existence check fails', path: 'index.d.ts', damage: (path) => symlinkSync('index.d.ts', path) },
    { input: 'a malformed fence', path: join('contracts', 'any-fence.json'), damage: (path) => writeFileSync(path, '{malformed-json') },
    { input: 'a fence without a ceiling', path: join('contracts', 'any-fence.json'), damage: (path) => writeFileSync(path, '{}') },
  ];

  it.each(brokenInputs)('returns 1, names the path and prints no result for $input in-process', async ({ path, damage }) => {
    const root = createPolicyFixture([]);
    const broken = join(root, path);
    mkdirSync(join(root, 'bin'));
    damage(broken);
    const out: string[] = [];
    const errors: string[] = [];

    const code = await runPolicyCli(root, { log: (line) => out.push(line), error: (line) => errors.push(line) });

    expect(code).toBe(1);
    expect(errors).toEqual([expect.stringContaining(`IRONCLAD M9 — cannot run the gate: Failed to load ${broken}: `)]);
    expect(out).toEqual([]);
  });

  it('does not report a defect of the gate itself as an input failure', async () => {
    const defect = new Error('gate defect');
    const parse = vi.spyOn(PolicyFence, 'parse').mockImplementation(() => { throw defect; });
    try {
      await expect(runPolicyCli(createPolicyFixture([]), { log: () => undefined, error: () => undefined })).rejects.toBe(defect);
    } finally {
      parse.mockRestore();
    }
  });

  it('names the path when the thrown value is not an Error', () => {
    const failure = PolicyInputError.fromCause('contracts/any-fence.json', null);

    expect(failure.path).toBe('contracts/any-fence.json');
    expect(failure.message).toBe('Failed to load contracts/any-fence.json: the thrown value is not an Error');
  });
});
