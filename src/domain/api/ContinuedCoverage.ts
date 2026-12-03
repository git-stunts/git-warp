import OpticError from '../errors/OpticError.ts';
import PageContinuation from './PageContinuation.ts';

/**
 * Coverage of a completed page that did not reach the end of its question (#1052). A
 * completed page is not a complete answer. Ask for the next page with
 * `query.resume(coverage.continuation).read()`.
 */
export default class ContinuedCoverage {
  readonly continuation: PageContinuation;

  constructor(continuation: PageContinuation) {
    if (!(continuation instanceof PageContinuation)) {
      throw new OpticError('Continued coverage needs a PageContinuation');
    }
    this.continuation = continuation;
    Object.freeze(this);
  }
}
