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

// Oracle: review case 1644-1, finding F2. A changed line inside a branch arm or a statement that
// no test runs fails, also when the statement starts on an earlier line. The report is a real one:
// the coverage runner measures SOURCE with CALLS. `!` marks a line that must fail when it changes,
// `=` one that must pass, and `-` one that runs nothing. V8 counts a default
// argument as run with its function, so that line passes. A line without a mark is not checked.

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
  '- export type Name =',
  "-   | 'a';",
  '- export interface Shape {',
  '-   readonly name: Name;',
  '- }',
];
const CALLS = `m.ternary(true); m.fallback('x'); m.condition(false, true); m.build(true); m.noElse({ on: true });
  m.nested([1]); m.never([]); m.inCondition([1]); m.withDefault(1); m.text(true);`;
const TEXT = `${SOURCE.map((line) => line.slice(2)).join('\n')}\n`;

let root: string;
let file: CoveredFile;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'covered-line-'));
  const files = {
    'package.json': '{ "type": "module" }',
    'vitest.config.ts': "export default { test: { coverage: { include: ['src/**/*.ts'], thresholds: { lines: 0, autoUpdate: false } } } };\n",
    'src/shapes.ts': TEXT,
    'test/unit/shapes.test.ts': `import { expect, it } from 'vitest';\nimport * as m from '../../src/shapes.ts';\nit('runs', () => { ${CALLS} expect(m).toBeDefined(); });\n`,
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir');
  const run = spawnSync(process.execPath, [resolve('scripts/RunCoverageTests.ts'), 'report'], { cwd: root, encoding: 'utf8', timeout: RUN_TIMEOUT });
  expect(run.status, run.stdout + run.stderr).toBe(0);
  const covered = CoverageReport.fromJson(readFileSync(join(root, 'coverage/coverage-final.json'), 'utf8'), new Set(['src/shapes.ts'])).fileFor('src/shapes.ts');
  if (covered === null) throw new Error('the report lost src/shapes.ts');
  file = covered;
}, RUN_TIMEOUT);

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const marked = (mark: string) => SOURCE.flatMap((line, index) => (line.startsWith(mark) ? [[index + 1, line.slice(2)] as const] : []));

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
});

describe('CoveredLine', () => {
  it.each([
    ['a line number below 1', { number: 0, hits: 1, coveredBranches: 0, totalBranches: 0 }],
    ['a fractional hit count', { number: 1, hits: 0.5, coveredBranches: 0, totalBranches: 0 }],
    ['more covered than total branches', { number: 1, hits: 1, coveredBranches: 2, totalBranches: 1 }],
  ])('refuses %s', (_label, options) => {
    expect(() => new CoveredLine(options)).toThrow('coverage-report: invalid line');
  });
});
