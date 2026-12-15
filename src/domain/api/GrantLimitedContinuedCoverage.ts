import OpticError from '../errors/OpticError.ts';
import ContinuedCoverage from './ContinuedCoverage.ts';
import type PageContinuation from './PageContinuation.ts';

/**
 * Coverage of a page stopped by its own grant's record allowance while the read still
 * had records left (#1052). Its continuation resumes at the position after the last one the
 * page finished, so a resume under a wider grant reads the remaining records once each, still
 * within what the first grant has left.
 */
export default class GrantLimitedContinuedCoverage extends ContinuedCoverage {
  /** The effective page record allowance. Inventory uses the smaller of the record and work limits. */
  readonly recordLimit: number;

  constructor(fields: { readonly continuation: PageContinuation; readonly recordLimit: number }) {
    super(fields.continuation);
    if (!Number.isSafeInteger(fields.recordLimit) || fields.recordLimit <= 0) {
      throw new OpticError('Grant-limited continued coverage needs a positive integer record limit');
    }
    this.recordLimit = fields.recordLimit;
    Object.freeze(this);
  }
}
