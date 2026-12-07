import type CompleteCoverage from '../../api/CompleteCoverage.ts';

/**
 * The end of a page whose next record passes its record limit (#1052), and where a later page
 * resumes: after the last position the page finished. Whether the page continues there depends
 * on which limit stopped it, which the page's execution decides. Only a pager makes one, from a
 * position it built.
 */
export default class ReadBudgetStop<Position> {
  readonly resume: Position;

  constructor(resume: Position) {
    this.resume = resume;
    Object.freeze(this);
  }

  /** Whether a page ended at its record limit; it narrows the end to a stop at the page's own position type. */
  static stopped<Position>(end: Position | CompleteCoverage | ReadBudgetStop<Position>): end is ReadBudgetStop<Position> {
    return end instanceof ReadBudgetStop;
  }
}
