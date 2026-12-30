// SPDX-License-Identifier: Apache-2.0

import type CoverageReport from './CoverageReport.ts';
import type SourceCode from './SourceCode.ts';
import TouchedFileCoverage from './TouchedFileCoverage.ts';
import type TouchedLines from './TouchedLines.ts';

const TABLE_HEADER = Object.freeze([
  '| File | Touched executable lines | Covered | Uncovered lines | Touched branches |',
  '| --- | ---: | ---: | --- | --- |',
]);
const NONE = 'none';

/**
 * The touched-line coverage table of a change (AGENTS.md, "Refactor Gates").
 *
 * Each touched file in the coverage report gets one row. A touched file outside the report
 * (a port, a script, a test, a document) is listed by path, for separate evidence.
 */
export default class TouchedLineTable {
  readonly rows: readonly TouchedFileCoverage[];
  readonly outsideReport: readonly string[];

  private constructor(rows: readonly TouchedFileCoverage[], outsideReport: readonly string[]) {
    this.rows = Object.freeze([...rows]);
    this.outsideReport = Object.freeze([...outsideReport]);
    Object.freeze(this);
  }

  static from(touched: TouchedLines, report: CoverageReport, sourceOf: (path: string) => SourceCode): TouchedLineTable {
    const rows: TouchedFileCoverage[] = [];
    const outside: string[] = [];
    for (const path of touched.paths()) {
      const file = report.fileFor(path);
      if (file === null) outside.push(path);
      else rows.push(TouchedFileCoverage.of(file, sourceOf(path), touched.linesOf(path)));
    }
    return new TouchedLineTable(rows, outside);
  }

  /** The files with a touched line or branch that has no coverage. */
  get incompleteRows(): readonly TouchedFileCoverage[] {
    return this.rows.filter((row) => !row.complete);
  }

  toMarkdown(): string {
    return [...this.tableSection(), ...this.outsideSection()].join('\n');
  }

  private tableSection(): readonly string[] {
    if (this.rows.length === 0) return ['No touched file is in the coverage report.', ''];
    const touched = this.rows.reduce((sum, row) => sum + row.touchedLines.length, 0);
    const covered = this.rows.reduce((sum, row) => sum + row.coveredLines.length, 0);
    return [
      ...TABLE_HEADER,
      ...this.rows.map((row) => tableRow(row)),
      '',
      `Touched lines covered: ${covered}/${touched}. Files with uncovered touched lines or branches: ${this.incompleteRows.length}.`,
      '',
    ];
  }

  private outsideSection(): readonly string[] {
    if (this.outsideReport.length === 0) return [];
    return ['Touched files outside the coverage report:', '', ...this.outsideReport.map((path) => `- \`${path}\``), ''];
  }
}

function tableRow(row: TouchedFileCoverage): string {
  const branches = row.totalBranches === 0 ? NONE : `${row.coveredBranches}/${row.totalBranches}`;
  const cells = [`\`${row.path}\``, String(row.touchedLines.length), String(row.coveredLines.length), ranges(row.uncoveredLines), branches];
  return `| ${cells.join(' | ')} |`;
}

/** Ascending line numbers as compact ranges: `4-6, 9`. */
function ranges(lines: readonly number[]): string {
  const spans: [number, number][] = [];
  for (const line of lines) {
    const last = spans.at(-1);
    if (last !== undefined && last[1] + 1 === line) last[1] = line;
    else spans.push([line, line]);
  }
  if (spans.length === 0) return NONE;
  return spans.map(([start, end]) => (start === end ? String(start) : `${start}-${end}`)).join(', ');
}
