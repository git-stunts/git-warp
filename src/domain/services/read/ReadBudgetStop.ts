import type ConeNeighbourhoodCursor from './ConeNeighbourhoodCursor.ts';

/**
 * The end of a page whose next record passes its record limit (#1052), and where a later page
 * resumes: after the last edge position the page finished. Whether the page continues there
 * depends on which limit stopped it, which the page's execution decides. Only the pager makes
 * one, from a cursor it built.
 */
export default class ReadBudgetStop {
  readonly resume: ConeNeighbourhoodCursor;

  constructor(resume: ConeNeighbourhoodCursor) {
    this.resume = resume;
    Object.freeze(this);
  }
}
