import { describe, expect, it } from 'vitest';

import CoverageReport from '../../../../scripts/coverage-evidence/CoverageReport.ts';
import SourceCode from '../../../../scripts/coverage-evidence/SourceCode.ts';
import TouchedLines from '../../../../scripts/coverage-evidence/TouchedLines.ts';
import TouchedLineTable from '../../../../scripts/coverage-evidence/TouchedLineTable.ts';
import reportJson from './reportJson.ts';

// Oracle: AGENTS.md "Refactor Gates". Each touched line of a file in the coverage report is
// mapped onto the report; touched files outside the report are listed for separate evidence.

const statement = (line: number, hits: number) => [line, 0, null, hits] as const;
const REPORT = reportJson({
  '/app/src/domain/Value.ts': {
    statements: [statement(1, 1), statement(3, 2), ...[4, 5, 6, 9].map((line) => statement(line, 0))],
    branches: [{ type: 'if', at: statement(3, 2), arms: [statement(3, 2), 0] }],
  },
  '/app/src/domain/Whole.ts': {
    statements: [statement(1, 3), statement(2, 1)],
    branches: [{ type: 'if', at: statement(2, 1), arms: [statement(2, 1), 1] }],
  },
  '/app/src/domain/Comments.ts': { statements: [statement(10, 1)] },
});

const TRACKED_PATHS = new Set(['src/domain/Value.ts', 'src/domain/Whole.ts', 'src/domain/Comments.ts']);

const sourceOf = (path: string) => new SourceCode(path, 'code;\n'.repeat(10));

function table(touched: TouchedLines): TouchedLineTable {
  return TouchedLineTable.from(touched, CoverageReport.fromJson(REPORT, TRACKED_PATHS), sourceOf);
}

function diff(files: Record<string, string>): string {
  return Object.entries(files)
    .flatMap(([path, hunk]) => [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, ...hunk.split('\n')])
    .join('\n');
}

const TOUCHED = TouchedLines.fromUnifiedDiff(diff({
  'src/domain/Value.ts': '@@ -0,0 +1,9 @@\n+a\n+b\n+c\n+d\n+e\n+f\n+g\n+h\n+i',
  'src/domain/Whole.ts': '@@ -1,2 +1,2 @@\n-x\n-y\n+a\n+b',
  'src/domain/Comments.ts': '@@ -1 +1 @@\n-// old\n+// new',
  'src/ports/ClockPort.ts': '@@ -1 +1 @@\n-x\n+y',
  'CHANGELOG.md': '@@ -1 +1 @@\n-x\n+y',
}));

describe('TouchedLineTable', () => {
  it('maps the touched executable lines of each reported file onto its coverage', () => {
    const rows = table(TOUCHED).rows;

    expect(rows.map((row) => row.path)).toEqual(['src/domain/Comments.ts', 'src/domain/Value.ts', 'src/domain/Whole.ts']);
    expect(rows[1]).toMatchObject({
      touchedLines: [1, 3, 4, 5, 6, 9], coveredLines: [1, 3], uncoveredLines: [4, 5, 6, 9],
      coveredBranches: 1, totalBranches: 2,
    });
    expect(rows[1]?.complete).toBe(false);
    expect(rows[2]).toMatchObject({ touchedLines: [1, 2], uncoveredLines: [], coveredBranches: 2, totalBranches: 2 });
    expect(rows[2]?.complete).toBe(true);
    expect(rows[0]).toMatchObject({ touchedLines: [], uncoveredLines: [] });
    expect(rows[0]?.complete).toBe(true);
  });

  it('names the files with an uncovered touched line or branch', () => {
    expect(table(TOUCHED).incompleteRows.map((row) => row.path)).toEqual(['src/domain/Value.ts']);
  });

  it('lists touched files that the coverage report does not include', () => {
    expect(table(TOUCHED).outsideReport)
      .toEqual(['CHANGELOG.md', 'src/ports/ClockPort.ts']);
  });

  it('prints a Markdown table with compressed uncovered ranges and the outside list', () => {
    expect(table(TOUCHED).toMarkdown()).toBe([
      '| File | Touched executable lines | Covered | Uncovered lines | Touched branches |',
      '| --- | ---: | ---: | --- | --- |',
      '| `src/domain/Comments.ts` | 0 | 0 | none | none |',
      '| `src/domain/Value.ts` | 6 | 2 | 4-6, 9 | 1/2 |',
      '| `src/domain/Whole.ts` | 2 | 2 | none | 2/2 |',
      '',
      'Touched lines covered: 4/8. Files with uncovered touched lines or branches: 1.',
      '',
      'Touched files outside the coverage report:',
      '',
      '- `CHANGELOG.md`',
      '- `src/ports/ClockPort.ts`',
      '',
    ].join('\n'));
  });

  it('says so when no touched file is in the report', () => {
    const touched = TouchedLines.fromUnifiedDiff(diff({ 'README.md': '@@ -1 +1 @@\n-x\n+y' }));

    expect(table(touched).toMarkdown()).toBe([
      'No touched file is in the coverage report.',
      '',
      'Touched files outside the coverage report:',
      '',
      '- `README.md`',
      '',
    ].join('\n'));
  });
});
