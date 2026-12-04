// SPDX-License-Identifier: Apache-2.0

import type CloverFile from './CloverFile.ts';
import type CloverLine from './CloverLine.ts';

/** The coverage of the touched executable lines of one file in the coverage report. */
export default class TouchedFileCoverage {
  readonly path: string;
  /** Touched lines that the report counts as executable, ascending. */
  readonly touchedLines: readonly number[];
  readonly coveredLines: readonly number[];
  readonly uncoveredLines: readonly number[];
  readonly coveredBranches: number;
  readonly totalBranches: number;

  private constructor(path: string, lines: readonly CloverLine[]) {
    this.path = path;
    this.touchedLines = Object.freeze(lines.map((line) => line.number));
    this.coveredLines = Object.freeze(lines.filter((line) => line.covered).map((line) => line.number));
    this.uncoveredLines = Object.freeze(lines.filter((line) => !line.covered).map((line) => line.number));
    this.coveredBranches = lines.reduce((sum, line) => sum + line.coveredBranches, 0);
    this.totalBranches = lines.reduce((sum, line) => sum + line.totalBranches, 0);
    Object.freeze(this);
  }

  /** Maps the touched line numbers of `file` onto its executable lines; other touched lines are not executable. */
  static of(file: CloverFile, touched: readonly number[]): TouchedFileCoverage {
    const lines = touched.flatMap((number) => {
      const line = file.lineAt(number);
      return line === null ? [] : [line];
    });
    return new TouchedFileCoverage(file.path, lines);
  }

  /** True when every touched executable line and every branch on them is covered. */
  get complete(): boolean {
    return this.uncoveredLines.length === 0 && this.coveredBranches === this.totalBranches;
  }
}
