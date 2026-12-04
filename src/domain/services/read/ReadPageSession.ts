import type ReadAccounting from '../../api/ReadAccounting.ts';
import type ReadBudget from '../../api/ReadBudget.ts';
import type WarpReadRequest from '../../api/WarpReadRequest.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import type ConeNeighbourhoodCursor from './ConeNeighbourhoodCursor.ts';

type ReadPageSessionFields = {
  readonly request: WarpReadRequest;
  readonly cone: ConeLaneBasis;
  readonly basis: ConeBasis;
  readonly budget: ReadBudget;
  readonly spent: ReadAccounting;
  readonly cursor: ConeNeighbourhoodCursor;
};

/**
 * One paged read between two pages (#1052): the bindings every page shares (the first
 * page's request, its basis and its granted budget), what the pages so far spent, and where
 * the next page starts. All pages read at the first page's basis. The first grant's budget is
 * the cap of the whole session: a later page's grant can narrow that page, but never resets
 * or extends the session.
 */
export default class ReadPageSession {
  readonly request: WarpReadRequest;
  readonly cone: ConeLaneBasis;
  readonly basis: ConeBasis;
  readonly budget: ReadBudget;
  readonly spent: ReadAccounting;
  readonly cursor: ConeNeighbourhoodCursor;

  constructor(fields: ReadPageSessionFields) {
    this.request = fields.request;
    this.cone = fields.cone;
    this.basis = fields.basis;
    this.budget = fields.budget;
    this.spent = fields.spent;
    this.cursor = fields.cursor;
    Object.freeze(this);
  }

  /** The records the session may still read. */
  remainingRecords(): number {
    return this.budget.records - this.spent.records;
  }

  /**
   * The records one page may read under `grant`, the grant access gave that page: the smaller
   * of its `records` limit and what the session has left. A continuation preserves progress,
   * not permission: a narrower grant caps the page, and a wider one does not extend the session.
   */
  pageRecordLimit(grant: ReadBudget): number {
    return Math.min(grant.records, this.remainingRecords());
  }

  /**
   * Whether `grant`, not the session remainder, limits a page: its `records` limit is below
   * what the session has left. A page that such a grant stops can continue under a wider one.
   */
  grantLimits(grant: ReadBudget): boolean {
    return grant.records < this.remainingRecords();
  }

  /** The session after one more page, which spent `spent` in total and stopped at `cursor`. */
  next(spent: ReadAccounting, cursor: ConeNeighbourhoodCursor): ReadPageSession {
    return new ReadPageSession({ ...this, spent, cursor });
  }

  /** Whether a resumed request asks the same question, as the same observer, for the same purpose. */
  binds(request: WarpReadRequest): boolean {
    const first = this.request;
    return request.question === first.question
      && request.subject === first.subject
      && request.observer.toString() === first.observer.toString()
      && request.purpose.toString() === first.purpose.toString();
  }
}
