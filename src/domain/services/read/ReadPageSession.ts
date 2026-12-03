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
 * the next page starts. All pages read at the first page's basis, and the budget is never
 * reset by a later page.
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
