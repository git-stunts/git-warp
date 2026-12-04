import OpticError from '../errors/OpticError.ts';
import PageContinuation from './PageContinuation.ts';

/**
 * Coverage of a completed page that did not reach the end of its question (#1052). A
 * completed page is not a complete answer. Ask for the next page with
 * `query.resume(coverage.continuation).read()`. Each subclass names what stopped the page:
 * `PageSizeContinuedCoverage` when the page emitted its full size, and
 * `GrantLimitedContinuedCoverage` when the record limit of the page's own grant stopped it
 * while the read still had records left. Narrow with `instanceof`. A caller that only wants
 * to know whether more pages exist checks `instanceof ContinuedCoverage`.
 */
export default abstract class ContinuedCoverage {
  readonly continuation: PageContinuation;

  /** Each subclass freezes itself after its own fields are set. */
  protected constructor(continuation: PageContinuation) {
    if (!(continuation instanceof PageContinuation)) {
      throw new OpticError('Continued coverage needs a PageContinuation');
    }
    this.continuation = continuation;
  }
}
