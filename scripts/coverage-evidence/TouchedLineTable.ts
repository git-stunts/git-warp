// SPDX-License-Identifier: Apache-2.0

import { isMeasured } from './CoverageFiles.ts';
import type CoverageReport from './CoverageReport.ts';
import type SourceCode from './SourceCode.ts';
import TouchedFileCoverage from './TouchedFileCoverage.ts';
import type TouchedLines from './TouchedLines.ts';

const TABLE_HEADER = Object.freeze([
  '| File | Touched executable lines | Covered | Uncovered lines | Touched branches |',
  '| --- | ---: | ---: | --- | --- |',
]);
const NONE = 'none';
const OUTSIDE_TITLE = 'Touched files outside the coverage report:';
const MISSING_TITLE = 'Touched files that the coverage run measures, but that are missing from the report:';
/** The remedy for a count that V8 made too low, which a test cannot repair. */
export const UNDERCOUNT_REMEDY = 'V8 counts the code after `x ?? await y` only for the runs that awaited, '
  + 'and also after `||`, `&&`, `??=`, `||=`, `&&=` and `on ? x : await y`. Put the `await` in a statement of its own.';
const UNDERCOUNT_TITLE = `Touched lines where a missing \`else\` has a count below zero, which counts as not run. ${UNDERCOUNT_REMEDY}`;

/**
 * The touched-line coverage table of a change (AGENTS.md, "Refactor Gates").
 *
 * Each touched file in the coverage report gets one row. A touched file outside the report
 * (a port, a script, a test, a document) is listed by path, for separate evidence.
 * A touched file that the coverage run measures must be in the report: it is `missing` otherwise.
 */
export default class TouchedLineTable {
  readonly rows: readonly TouchedFileCoverage[];
  readonly outsideReport: readonly string[];
  /** Touched files that the coverage run measures, and that the report does not have. */
  readonly missing: readonly string[];

  private constructor(rows: readonly TouchedFileCoverage[], absent: readonly string[]) {
    this.rows = Object.freeze([...rows]);
    this.outsideReport = Object.freeze(absent.filter((path) => !isMeasured(path)));
    this.missing = Object.freeze(absent.filter((path) => isMeasured(path)));
    Object.freeze(this);
  }

  static from(touched: TouchedLines, report: CoverageReport, sourceOf: (path: string) => SourceCode): TouchedLineTable {
    const rows: TouchedFileCoverage[] = [];
    const absent: string[] = [];
    for (const path of touched.paths()) {
      const file = report.fileFor(path);
      if (file === null) absent.push(path);
      else rows.push(TouchedFileCoverage.of(file, sourceOf(path), touched.linesOf(path)));
    }
    return new TouchedLineTable(rows, absent);
  }

  /** The files with a touched line or branch that has no coverage. */
  get incompleteRows(): readonly TouchedFileCoverage[] {
    return this.rows.filter((row) => !row.complete);
  }

  toMarkdown(): string {
    return [...this.tableSection(), ...this.undercountSection(), ...pathSection(MISSING_TITLE, this.missing), ...pathSection(OUTSIDE_TITLE, this.outsideReport)].join('\n');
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

  private undercountSection(): readonly string[] {
    const lines = this.rows.flatMap(({ path, undercountedLines }) => undercountedLines.map((line) => `- \`${path}\` line ${line}`));
    return lines.length === 0 ? [] : [UNDERCOUNT_TITLE, '', ...lines, ''];
  }
}

function pathSection(title: string, paths: readonly string[]): readonly string[] {
  return paths.length === 0 ? [] : [title, '', ...paths.map((path) => `- \`${path}\``), ''];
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
