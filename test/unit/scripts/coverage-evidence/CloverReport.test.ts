import { describe, expect, it } from 'vitest';

import CloverFile from '../../../../scripts/coverage-evidence/CloverFile.ts';
import CloverLine from '../../../../scripts/coverage-evidence/CloverLine.ts';
import CloverReport from '../../../../scripts/coverage-evidence/CloverReport.ts';

// Oracle: the Istanbul clover reporter that Vitest's v8 provider uses. A `stmt` or `cond`
// line is one executable line; `count` is its hit count; on a `cond` line `truecount` is
// the number of covered branches and `falsecount` the number of uncovered branches.
// A `method` line reports a function, not a line, so it is not an executable line.
// Report paths are absolute on the machine that measured them; the report root is the
// prefix that turns the most report paths into paths that the head tracks (#1304). No
// single file, the first one included, decides it.

const CLOVER = `<?xml version="1.0" encoding="UTF-8"?>
<coverage generated="1" clover="3.2.0">
  <project timestamp="1" name="All files">
    <metrics statements="6" coveredstatements="4"/>
    <package name="domain">
      <metrics statements="4" coveredstatements="3"/>
      <file name="Value.ts" path="/app/src/domain/Value.ts">
        <metrics statements="4" coveredstatements="3"/>
        <line num="1" count="1" type="stmt"/>
        <line num="2" type="method" name="value" visibility="public" count="0"/>
        <line num="3" count="2" type="cond" truecount="1" falsecount="1"/>
        <line num="4" count="0" type="stmt"/>
        <line num="5" count="7" type="stmt"/>
      </file>
      <file name="Tom &amp; Jerry.ts" path="/app/src/domain/Tom &amp; Jerry.ts">
        <metrics statements="1" coveredstatements="1"/>
        <line num="1" count="1" type="stmt"/>
      </file>
    </package>
    <package name="other">
      <file name="Value.ts" path="/app/src/other/Value.ts">
        <metrics statements="1" coveredstatements="0"/>
        <line num="1" count="0" type="stmt"/>
      </file>
      <file name="Empty.ts" path="/app/src/other/Empty.ts"/>
    </package>
  </project>
</coverage>
`;
const TRACKED = new Set(['src/domain/Value.ts', 'src/domain/Tom & Jerry.ts', 'src/other/Value.ts', 'src/other/Empty.ts', 'README.md']);

function wrap(files: string): string {
  return `<?xml version="1.0"?><coverage>${files}</coverage>`;
}

describe('CloverReport', () => {
  it('maps a repository path onto its report file', () => {
    const file = CloverReport.fromXml(CLOVER, TRACKED).fileFor('src/domain/Value.ts');

    expect(file?.path).toBe('src/domain/Value.ts');
    expect(file?.executableLineNumbers()).toEqual([1, 3, 4, 5]);
    expect(file?.lineAt(1)?.covered).toBe(true);
    expect(file?.lineAt(4)?.covered).toBe(false);
    expect(file?.lineAt(2)).toBeNull();
    expect(file?.lineAt(3)).toMatchObject({ number: 3, hits: 2, coveredBranches: 1, totalBranches: 2 });
    expect(file?.lineAt(5)).toMatchObject({ coveredBranches: 0, totalBranches: 0 });
  });

  it('decodes XML entities in report paths and reads a file without lines', () => {
    const report = CloverReport.fromXml(CLOVER, TRACKED);

    expect(report.fileFor('src/domain/Tom & Jerry.ts')?.executableLineNumbers()).toEqual([1]);
    expect(report.fileFor('src/other/Empty.ts')?.executableLineNumbers()).toEqual([]);
  });

  it('does not match a path that only shares a suffix with a report path', () => {
    const report = CloverReport.fromXml(CLOVER, TRACKED);

    expect(report.fileFor('Value.ts')).toBeNull();
    expect(report.fileFor('domain/Value.ts')).toBeNull();
    expect(report.fileFor('README.md')).toBeNull();
  });

  it('refuses a document that is not a clover report or has no files', () => {
    expect(() => CloverReport.fromXml('{"total":{}}', TRACKED)).toThrow('clover-report: not a clover coverage report');
    expect(() => CloverReport.fromXml(wrap('<project/>'), TRACKED)).toThrow('clover-report: the report has no files');
  });

  it('refuses a malformed or duplicated line entry', () => {
    const file = (lines: string) => wrap(`<file name="a.ts" path="/r/src/a.ts">${lines}</file>`);
    const tracked = new Set(['src/a.ts']);

    expect(() => CloverReport.fromXml(file('<line num="x" count="1" type="stmt"/>'), tracked)).toThrow('clover-report: invalid line entry');
    expect(() => CloverReport.fromXml(file('<line num="1" count="1" type="cond" truecount="1"/>'), tracked))
      .toThrow('clover-report: invalid line entry');
    expect(() => CloverReport.fromXml(file('<line num="1" count="1" type="stmt"/><line num="1" count="0" type="stmt"/>'), tracked))
      .toThrow('clover-report: duplicate line 1');
    expect(() => CloverReport.fromXml(file('<line num="1" count="1" type="branch"/>'), tracked)).toThrow('clover-report: invalid line entry');
    expect(() => CloverReport.fromXml(file('<line num="1" count="1" type="cond" truecount="3" falsecount="0"/>'), tracked))
      .not.toThrow();
  });

  it('refuses a report whose root the tracked paths do not settle', () => {
    const two = wrap('<file path="/one/src/a.ts"/><file path="/two/src/a.ts"/>');

    expect(() => CloverReport.fromXml(two, new Set(['b.ts']))).toThrow('clover-report: no tracked path for /one/src/a.ts');
    expect(() => CloverReport.fromXml(two, new Set(['src/a.ts', 'a.ts']))).toThrow('clover-report: ambiguous root for /one/src/a.ts');
    expect(() => CloverReport.fromXml(two, new Set(['src/a.ts']))).toThrow('clover-report: /two/src/a.ts is outside the report root /one/');
    expect(() => CloverReport.fromXml(wrap('<file path="/one/src/a.ts"/><file path="/one/src/a.ts"/>'), new Set(['src/a.ts'])))
      .toThrow('clover-report: duplicate file src/a.ts');
  });

  // Oracle: git-stunts/git-warp#1304 (review finding F-8 on PR #1301). The report settles its
  // own root; the position of a file in the report does not.
  it('maps a report whose first file has another root', () => {
    const report = CloverReport.fromXml(wrap('<file path="/opt/tool/runtime.ts"><line num="1" count="9" type="stmt"/></file>'
      + '<file path="/app/src/a.ts"><line num="4" count="2" type="stmt"/></file><file path="/app/src/b.ts"/>'),
    new Set(['src/a.ts', 'src/b.ts']));

    expect(report.fileFor('src/a.ts')?.lineAt(4)?.hits).toBe(2);
    expect(report.fileFor('src/b.ts')?.executableLineNumbers()).toEqual([]);
    expect(report.fileFor('runtime.ts')).toBeNull();
    expect(report.fileFor('/opt/tool/runtime.ts')).toBeNull();
  });

  it('settles a first file that fits two roots with the other files of the report', () => {
    const report = CloverReport.fromXml(wrap('<file path="/app/src/index.ts"/><file path="/app/src/a.ts"/>'),
      new Set(['index.ts', 'src/index.ts', 'src/a.ts']));

    expect(report.fileFor('src/index.ts')).not.toBeNull();
    expect(report.fileFor('index.ts')).toBeNull();
  });

  it('refuses a tracked file that the report also places under a less common root, in any position', () => {
    const tracked = new Set(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    const stray = '<file path="/two/src/c.ts"/>';
    const common = '<file path="/one/src/a.ts"/><file path="/one/src/b.ts"/>';

    for (const files of [`${stray}${common}`, `${common}${stray}`]) {
      expect(() => CloverReport.fromXml(wrap(files), tracked)).toThrow('clover-report: /two/src/c.ts is outside the report root /one/');
    }
  });

  it('refuses a nested pair of roots that the same number of files support', () => {
    const nested = wrap('<file path="/one/a.ts"/><file path="/one/src/b.ts"/>');

    expect(() => CloverReport.fromXml(nested, new Set(['a.ts', 'b.ts']))).toThrow('clover-report: ambiguous root for /one/a.ts');
  });
});

describe('clover report values', () => {
  it.each([
    ['a line number below 1', { number: 0, hits: 1, coveredBranches: 0, totalBranches: 0 }],
    ['a fractional hit count', { number: 1, hits: 0.5, coveredBranches: 0, totalBranches: 0 }],
    ['more covered than total branches', { number: 1, hits: 1, coveredBranches: 2, totalBranches: 1 }],
  ])('refuses a line with %s', (_label, options) => {
    expect(() => new CloverLine(options)).toThrow('clover-report: invalid line entry');
  });

  it('refuses a file without a path', () => {
    expect(() => new CloverFile('', [])).toThrow('clover-report: file without a path');
  });

  it('refuses a report file without a path attribute', () => {
    const report = wrap('<file name="a.ts" path="src/a.ts"/><file name="b.ts"/>');

    expect(() => CloverReport.fromXml(report, new Set(['src/a.ts']))).toThrow('clover-report: file without a path');
  });

  it('refuses a report file with an empty path, which fits no root', () => {
    const report = wrap('<file path="/app/src/a.ts"/><file path=""/>');

    expect(() => CloverReport.fromXml(report, new Set(['src/a.ts']))).toThrow('clover-report: file without a path');
  });
});
