import OpticError from '../errors/OpticError.ts';
import ContinuedCoverage from './ContinuedCoverage.ts';
import type PageContinuation from './PageContinuation.ts';
import PageSize from './PageSize.ts';

/**
 * Coverage of a page that emitted its full `pageSize` with positions left (#1052). Its
 * continuation reads the next page.
 */
export default class PageSizeContinuedCoverage extends ContinuedCoverage {
  /** The page size the page filled. */
  readonly pageSize: PageSize;

  constructor(fields: { readonly continuation: PageContinuation; readonly pageSize: PageSize }) {
    super(fields.continuation);
    if (!(fields.pageSize instanceof PageSize)) {
      throw new OpticError('Page-size continued coverage needs a PageSize');
    }
    this.pageSize = fields.pageSize;
    Object.freeze(this);
  }
}
