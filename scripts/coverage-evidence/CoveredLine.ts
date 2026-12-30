// SPDX-License-Identifier: Apache-2.0

/** The options of one executable line. */
export type CoveredLineOptions = {
  readonly number: number;
  /** The lowest hit count of the innermost statements of the line's code. */
  readonly hits: number;
  readonly coveredBranches: number;
  readonly totalBranches: number;
};

/** The coverage of one executable line: its statements, and the branch arms that its code decides or belongs to. */
export default class CoveredLine {
  readonly number: number;
  readonly hits: number;
  readonly coveredBranches: number;
  readonly totalBranches: number;

  constructor(options: CoveredLineOptions) {
    const { number, hits, coveredBranches, totalBranches } = options;
    const counts = [hits, coveredBranches, totalBranches];
    if (!Number.isSafeInteger(number) || number < 1 || !counts.every((count) => Number.isSafeInteger(count) && count >= 0)
      || coveredBranches > totalBranches) {
      throw new Error('coverage-report: invalid line');
    }
    this.number = number;
    this.hits = hits;
    this.coveredBranches = coveredBranches;
    this.totalBranches = totalBranches;
    Object.freeze(this);
  }

  /** A line is covered when a test executed it at least once. */
  get covered(): boolean {
    return this.hits > 0;
  }
}
