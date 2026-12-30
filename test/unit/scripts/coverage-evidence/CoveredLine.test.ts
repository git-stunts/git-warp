import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type CoveredFile from '../../../../scripts/coverage-evidence/CoveredFile.ts';
import CoveredLine from '../../../../scripts/coverage-evidence/CoveredLine.ts';
import CoverageReport from '../../../../scripts/coverage-evidence/CoverageReport.ts';
import SourceCode from '../../../../scripts/coverage-evidence/SourceCode.ts';
import TouchedFileCoverage from '../../../../scripts/coverage-evidence/TouchedFileCoverage.ts';
import TouchedLines from '../../../../scripts/coverage-evidence/TouchedLines.ts';
import TouchedLineTable from '../../../../scripts/coverage-evidence/TouchedLineTable.ts';

// Oracle: review case 1644-1, finding F2. A changed line inside a branch arm or a statement that
// no test runs fails, also when the statement starts on an earlier line. The report is a real one:
// the coverage runner measures SOURCE with CALLS. `!` marks a line that must fail when it changes,
// `=` one that must pass, and `-` one that runs nothing. V8 counts a default
// argument as run with its function, and the argument of an optional call as run with its
// statement, so those lines pass. A line without a mark is not checked.
//
// Oracle: git-stunts/git-warp#1653. V8 counts the code after `x ?? await y`, and after each other
// form of `belowZero` to `andAssign`, only for the runs that awaited, so an `if` can have a lower count than its body, and its missing else one below zero.

const RUN_TIMEOUT = 80000;
const SOURCE = [
  '  export function ternary(flag: boolean): string {',
  '    return flag',
  "=     ? 'yes'",
  "!     : 'no'.repeat(2);",
  '  }',
  '  export function fallback(value: string | null): string {',
  '    return value',
  "!     ?? 'none'.trim();",
  '  }',
  '  export function condition(a: boolean, b: boolean): number {',
  '    if (a',
  '!     && !b) {',
  '!     return 1;',
  '-     // a comment in a block that no test runs',
  '    }',
  '=   return 0;',
  '  }',
  '  export function build(flag: boolean): { readonly name: string } {',
  '    return {',
  "!     name: flag ? 'a' : 'b',",
  '    };',
  '  }',
  '  export function unrun(',
  '-   value: number,',
  '  ): number {',
  '!   return Math.max(',
  '!     value,',
  '!     1,',
  '-   );',
  '  }',
  '  export function noElse(value: { readonly on: boolean }): number {',
  '    let total = 0;',
  '    if (',
  '!     value.on',
  '    ) {',
  '=     total += 1;',
  '    }',
  '=   return total;',
  '  }',
  '  export function nested(values: readonly number[]): readonly number[] {',
  '=   return values.map((value) => {',
  '      return value',
  '=       + 1;',
  '    });',
  '  }',
  '  export function never(values: readonly number[]): readonly number[] {',
  '    return values.filter(',
  '!     (value) => value > 1,',
  '    );',
  '  }',
  '  export function inCondition(values: readonly number[]): number {',
  '    if (values.some((value) => {',
  '=     return value > 0;',
  '    })) {',
  '      return 1;',
  '    }',
  '    return 0;',
  '  }',
  '  export function withDefault(',
  '=   size = 4,',
  '  ): number {',
  '=   return size;',
  '  }',
  '  export function text(flag: boolean): string {',
  '    return flag ? `one',
  '!     two` : `three',
  '!     four`;',
  '  }',
  '  export function empties(value: readonly number[] | null, flag: boolean): readonly object[] {',
  '    const list = value',
  '!     ?? [];',
  '    const map = flag ? list',
  '!     : {};',
  '    if (flag) return [map];',
  '    const unrun: readonly number[] =',
  '!     [];',
  '    return unrun.map(() => map);',
  '  }',
  '  export function placeholder(flag: boolean): string {',
  "    return `${flag ? 'x' : 'y'}",
  '=     after the last arm',
  '=   `;',
  '  }',
  '  export function unrunPlaceholder(flag: boolean, name: string): string {',
  "    return flag ? 'x' : `${name}",
  '!     in an arm that no test runs',
  '    `;',
  '  }',
  '  export function optionalCall(listener: ((size: number) => void) | null): void {',
  '    listener?.(',
  '=     Math.max(1, 2),',
  '    );',
  '  }',
  '  export async function belowZero(known: number | null, on: boolean): Promise<number> {',
  '    let total = known ?? await Promise.resolve(1);',
  '!   if (on) {',
  '=     total += 1;',
  '    }',
  '=   return total;',
  '  }',
  '  export async function orAwait(known: number | null, on: boolean): Promise<number | null> {',
  '    let total = known || await Promise.resolve(1);',
  '!   if (on) {',
  '=     total = 2;',
  '    }',
  '=   return total;',
  '  }',
  '  export async function andAwait(known: number | null, on: boolean): Promise<number | null> {',
  '    let total = known && await Promise.resolve(1);',
  '!   if (on) {',
  '=     total = 2;',
  '    }',
  '=   return total;',
  '  }',
  '  export async function lastArm(known: number | null, on: boolean): Promise<number | null> {',
  '    let total = on ? 1 : await Promise.resolve(1);',
  '!   if (on) {',
  '=     total = 2;',
  '    }',
  '=   return total;',
  '  }',
  '  export async function nullishAssign(known: number | null, on: boolean): Promise<number | null> {',
  '    let total = known; total ??= await Promise.resolve(1);',
  '!   if (on) {',
  '=     total = 2;',
  '    }',
  '=   return total;',
  '  }',
  '  export async function orAssign(known: number | null, on: boolean): Promise<number | null> {',
  '    let total = known; total ||= await Promise.resolve(1);',
  '!   if (on) {',
  '=     total = 2;',
  '    }',
  '=   return total;',
  '  }',
  '  export async function andAssign(known: number | null, on: boolean): Promise<number | null> {',
  '    let total = known; total &&= await Promise.resolve(1);',
  '!   if (on) {',
  '=     total = 2;',
  '    }',
  '=   return total;',
  '  }',
  '  export async function neverAwaited(known: number | null): Promise<number> {',
  '    const total = known ?? await Promise.resolve(1);',
  '!   return total + 1;',
  '  }',
  '  export async function remedy(known: number | null, on: boolean): Promise<number> {',
  '    let total = known;',
  '=   if (total === null) {',
  '=     total = await Promise.resolve(1);',
  '    }',
  '=   if (on) {',
  '=     total += 1;',
  '    }',
  '=   return total;',
  '  }',
  '- export type Name =',
  "-   | 'a';",
  '- export interface Shape {',
  '-   readonly name: Name;',
  '- }',
];
const CALLS = `m.ternary(true); m.fallback('x'); m.condition(false, true); m.build(true); m.noElse({ on: true });
  m.nested([1]); m.never([]); m.inCondition([1]); m.withDefault(1); m.text(true);
  m.empties([1], true); m.placeholder(true); m.unrunPlaceholder(true, 'a'); m.optionalCall(null); await m.neverAwaited(1);
  for (const f of [m.andAwait, m.andAssign]) { await f(null, true); await f(0, true); await f(1, false); }
  for (const f of [m.belowZero, m.remedy, m.orAwait, m.lastArm, m.nullishAssign, m.orAssign]) { await f(1, true); await f(2, true); await f(null, false); }`;
const TEXT = `${SOURCE.map((line) => line.slice(2)).join('\n')}\n`;

let root: string;
let report: CoverageReport;
let file: CoveredFile;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'covered-line-'));
  const files = {
    'package.json': '{ "type": "module" }',
    'vitest.config.ts': "export default { test: { coverage: { include: ['src/**/*.ts'], thresholds: { lines: 0, autoUpdate: false } } } };\n",
    'src/shapes.ts': TEXT,
    'src/ignored.ts': '/* v8 ignore file */\nexport const ignored = 1;\n',
    'src/types.ts': 'export type Only = 1;\n',
    'test/unit/shapes.test.ts': `import { expect, it } from 'vitest';\nimport * as m from '../../src/shapes.ts';\nit('runs', async () => { ${CALLS} expect(m).toBeDefined(); });\n`,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir');
  const run = spawnSync(process.execPath, [resolve('scripts/RunCoverageTests.ts'), 'report'], { cwd: root, encoding: 'utf8', timeout: RUN_TIMEOUT });
  expect(run.status, run.stdout + run.stderr).toBe(0);
  report = CoverageReport.fromJson(readFileSync(join(root, 'coverage/coverage-final.json'), 'utf8'), new Set(['src/shapes.ts', 'src/types.ts', 'src/ignored.ts']));
  const covered = report.fileFor('src/shapes.ts');
  if (covered === null) throw new Error('the report lost src/shapes.ts');
  file = covered;
}, RUN_TIMEOUT);

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const marked = (mark: string) => SOURCE.flatMap((line, index) => (line.startsWith(mark) ? [[index + 1, line.slice(2)] as const] : []));
/** The `if` after each form of a conditional await. */
const BELOW_ZERO = marked('!').flatMap(([line, text]) => (text === '  if (on) {' ? [line] : []));

describe('a changed line in a real coverage report', () => {
  const change = (line: number) => TouchedFileCoverage.of(file, new SourceCode('src/shapes.ts', TEXT), [line]);

  it.each(marked('!'))('%i fails: %s', (line) => {
    expect(change(line)).toMatchObject({ touchedLines: [line], complete: false });
  });

  it.each(marked('='))('%i passes: %s', (line) => {
    expect(change(line)).toMatchObject({ touchedLines: [line], complete: true });
  });

  it.each(marked('-'))('%i runs nothing: %s', (line) => {
    expect(change(line)).toMatchObject({ touchedLines: [], complete: true });
  });

  it('has one count below zero for each form of a conditional await', () => {
    expect(BELOW_ZERO).toHaveLength(7);
  });

  it.each(BELOW_ZERO)('%i counts a missing else below zero as an arm that did not run, on its own line only', (line) => {
    expect(change(line)).toMatchObject({ coveredLines: [line], undercountedLines: [line], coveredBranches: 1, totalBranches: 2 });
    expect(change(line + 1)).toMatchObject({ undercountedLines: [], complete: true });
  });

  it('misses a file that the coverage run ignores, and not one that has only types', () => {
    const touched = TouchedLines.fromUnifiedDiff(['src/ignored.ts', 'src/types.ts']
      .flatMap((path) => [`diff --git a/${path} b/${path}`, `+++ b/${path}`, '@@ -0,0 +1 @@', '+x']).join('\n'));
    const table = TouchedLineTable.from(touched, report, (path) => new SourceCode(path, 'export type Only = 1;\n'));

    expect(table).toMatchObject({ missing: ['src/ignored.ts'], outsideReport: [], incompleteRows: [] });
  });
});

describe('CoveredLine', () => {
  it.each([
    ['a line number below 1', { number: 0, hits: 1, coveredBranches: 0, totalBranches: 0, undercounted: false }],
    ['a fractional hit count', { number: 1, hits: 0.5, coveredBranches: 0, totalBranches: 0, undercounted: false }],
    ['more covered than total branches', { number: 1, hits: 1, coveredBranches: 2, totalBranches: 1, undercounted: false }],
  ])('refuses %s', (_label, options) => {
    expect(() => new CoveredLine(options)).toThrow('coverage-report: invalid line');
  });
});
