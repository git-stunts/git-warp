import { describe, expect, it } from 'vitest';

import CoverageReport from '../../../../scripts/coverage-evidence/CoverageReport.ts';
import CoveredFile from '../../../../scripts/coverage-evidence/CoveredFile.ts';
import reportJson from './reportJson.ts';

// Oracle: the Istanbul `coverage-final.json` that Vitest's v8 provider writes. Report paths are
// absolute on the machine that measured them; the report root is the prefix that turns the most
// report paths into paths that the head tracks (#1304). No single file decides it.

const LINE = { statements: [[1, 0, null, 3]] } as const;

function reportOf(paths: readonly string[], tracked: readonly string[]): CoverageReport {
  return CoverageReport.fromJson(reportJson(Object.fromEntries(paths.map((path) => [path, LINE]))), new Set(tracked));
}

function broken(change: Readonly<Record<string, unknown>>): string {
  const file = { path: '/app/src/a.ts', statementMap: {}, s: {}, branchMap: {}, b: {}, ...change };
  return JSON.stringify({ '/app/src/a.ts': file });
}

describe('CoverageReport', () => {
  it('maps a repository path onto its report file, and no path that only shares a suffix', () => {
    const report = reportOf(['/app/src/domain/Value.ts', '/app/src/other/Value.ts'], ['src/domain/Value.ts', 'src/other/Value.ts', 'README.md']);

    expect(report.fileFor('src/domain/Value.ts')?.path).toBe('src/domain/Value.ts');
    expect(report.fileFor('src/domain/Value.ts')?.lineAt(1, [{ position: { line: 1, column: 80 }, decisions: [] }])?.hits).toBe(3);
    for (const path of ['Value.ts', 'domain/Value.ts', 'README.md']) expect(report.fileFor(path)).toBeNull();
  });

  it('refuses a report without files and one that is not an Istanbul report', () => {
    expect(() => CoverageReport.fromJson('{}', new Set())).toThrow('coverage-report: the report has no files');
    expect(() => CoverageReport.fromJson('{"total":{}}', new Set())).toThrow();
    expect(() => CoverageReport.fromJson(broken({ path: '' }), new Set(['src/a.ts']))).toThrow('path');
    expect(() => new CoveredFile('', [], [])).toThrow('coverage-report: file without a path');
  });

  it('refuses a statement or a branch without its counts', () => {
    const range = { start: { line: 1, column: 0 }, end: { line: 1, column: 4 } };
    const branchMap = { 0: { type: 'cond-expr', loc: range, locations: [range, range] } };

    expect(() => CoverageReport.fromJson(broken({ statementMap: { 0: range } }), new Set(['src/a.ts'])))
      .toThrow('coverage-report: statement without a count in /app/src/a.ts');
    for (const b of [{}, { 0: [1] }]) {
      expect(() => CoverageReport.fromJson(broken({ branchMap, b }), new Set(['src/a.ts'])))
        .toThrow('coverage-report: branch without counts in /app/src/a.ts');
    }
  });

  // Oracle: git-stunts/git-warp#1653. The converter subtracts two counts only for a missing else.
  it('accepts a count below zero only for an arm without code of its own', () => {
    const range = { start: { line: 1, column: 0 }, end: { line: 1, column: 4 } };
    const none = { start: {}, end: {} };
    const read = (b: readonly number[], s = 1) => CoverageReport.fromJson(broken({
      statementMap: { 0: range }, s: { 0: s }, branchMap: { 0: { type: 'if', loc: range, locations: [range, none] } }, b: { 0: b },
    }), new Set(['src/a.ts'])).fileFor('src/a.ts')?.lineAt(1, []);

    expect(read([2, -2])).toMatchObject({ coveredBranches: 1, totalBranches: 2, undercounted: true });
    expect(read([2, 0])).toMatchObject({ coveredBranches: 1, totalBranches: 2, undercounted: false });
    expect(() => read([-1, 0])).toThrow('coverage-report: branch arm with a count below zero in /app/src/a.ts');
    expect(() => read([1, 0], -1)).toThrow();
    expect(() => read([1, -0.5])).toThrow();
  });

  it('refuses a report whose root the tracked paths do not settle', () => {
    const two = ['/one/src/a.ts', '/two/src/a.ts'];

    expect(() => reportOf(two, ['b.ts'])).toThrow('coverage-report: no tracked path for /one/src/a.ts');
    expect(() => reportOf(two, ['src/a.ts', 'a.ts'])).toThrow('coverage-report: ambiguous root for /one/src/a.ts');
    expect(() => reportOf(two, ['src/a.ts'])).toThrow('coverage-report: /two/src/a.ts is outside the report root /one/');
    expect(() => reportOf(['/one/a.ts', '/one/src/b.ts'], ['a.ts', 'b.ts'])).toThrow('coverage-report: ambiguous root for /one/a.ts');
  });

  it('refuses two entries for one file', () => {
    const [entry] = Object.values(JSON.parse(reportJson({ '/one/src/a.ts': LINE })));

    expect(() => CoverageReport.fromJson(JSON.stringify({ first: entry, second: entry }), new Set(['src/a.ts'])))
      .toThrow('coverage-report: duplicate file src/a.ts');
  });

  // Oracle: git-stunts/git-warp#1304 (review finding F-8 on PR #1301). The report settles its
  // own root; the position of a file in the report does not.
  it('maps a report whose first file has another root or fits two roots', () => {
    const foreign = reportOf(['/opt/tool/runtime.ts', '/app/src/a.ts', '/app/src/b.ts'], ['src/a.ts', 'src/b.ts']);
    const twoRoots = reportOf(['/app/src/index.ts', '/app/src/a.ts'], ['index.ts', 'src/index.ts', 'src/a.ts']);

    expect(foreign.fileFor('src/a.ts')).not.toBeNull();
    expect(foreign.fileFor('runtime.ts')).toBeNull();
    expect(foreign.fileFor('/opt/tool/runtime.ts')).toBeNull();
    expect(twoRoots.fileFor('src/index.ts')).not.toBeNull();
    expect(twoRoots.fileFor('index.ts')).toBeNull();
  });

  it('refuses a tracked file that the report also places under a less common root, in any position', () => {
    const common = ['/one/src/a.ts', '/one/src/b.ts'];

    for (const paths of [['/two/src/c.ts', ...common], [...common, '/two/src/c.ts']]) {
      expect(() => reportOf(paths, ['src/a.ts', 'src/b.ts', 'src/c.ts'])).toThrow('coverage-report: /two/src/c.ts is outside the report root /one/');
    }
  });
});
