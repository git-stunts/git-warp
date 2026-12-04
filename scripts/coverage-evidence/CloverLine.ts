// SPDX-License-Identifier: Apache-2.0

/** The options of one executable line in a clover report. */
export type CloverLineOptions = {
  readonly number: number;
  readonly hits: number;
  readonly coveredBranches: number;
  readonly totalBranches: number;
};

/**
 * One executable line of a clover report: a `stmt` line, or a `cond` line with its branches.
 * A `stmt` line has no branches.
 */
export default class CloverLine {
  readonly number: number;
  readonly hits: number;
  readonly coveredBranches: number;
  readonly totalBranches: number;

  constructor(options: CloverLineOptions) {
    const { number, hits, coveredBranches, totalBranches } = options;
    const counts = [hits, coveredBranches, totalBranches];
    if (!Number.isSafeInteger(number) || number < 1 || !counts.every((count) => Number.isSafeInteger(count) && count >= 0)
      || coveredBranches > totalBranches) {
      throw new Error('clover-report: invalid line entry');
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
