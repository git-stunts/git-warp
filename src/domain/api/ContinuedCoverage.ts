import OpticError from '../errors/OpticError.ts';
import PageContinuation from './PageContinuation.ts';

/** The page emitted its full size. */
export const PAGE_SIZE_LIMIT = 'page-size';
/** The record limit of the page's own grant stopped it below what the session has left. */
export const GRANT_LIMIT = 'grant';

/** The limit that stopped a continued page. */
export type ContinuedCoverageLimit = typeof PAGE_SIZE_LIMIT | typeof GRANT_LIMIT;

function isLimit(limit: string): limit is ContinuedCoverageLimit {
  return limit === PAGE_SIZE_LIMIT || limit === GRANT_LIMIT;
}

/**
 * Coverage of a completed page that did not reach the end of its question (#1052). A
 * completed page is not a complete answer. Ask for the next page with
 * `query.resume(coverage.continuation).read()`. `limit` says what stopped the page:
 * `'page-size'` when it emitted its full size, or `'grant'` when the record limit of the
 * page's own grant stopped it while the session still had records left. After a `'grant'`
 * page, a resume under a wider grant continues at the next unread edge.
 */
export default class ContinuedCoverage {
  readonly continuation: PageContinuation;
  readonly limit: ContinuedCoverageLimit;

  constructor(continuation: PageContinuation, limit: ContinuedCoverageLimit = PAGE_SIZE_LIMIT) {
    if (!(continuation instanceof PageContinuation)) {
      throw new OpticError('Continued coverage needs a PageContinuation');
    }
    if (!isLimit(limit)) {
      throw new OpticError('Continued coverage needs the limit page-size or grant');
    }
    this.continuation = continuation;
    this.limit = limit;
    Object.freeze(this);
  }
}
