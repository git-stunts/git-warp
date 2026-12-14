import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it, expect } from 'vitest';
import {
  stripInlineComments,
  findDeclarationAnyViolations,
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
});
