import EntityInventoryQuestion from '../../api/EntityInventoryQuestion.ts';
import type { OpticExecution } from '../../api/OpticObservation.ts';
import type PageSize from '../../api/PageSize.ts';
import PresenceCriteria from '../../api/PresenceCriteria.ts';
import type ReadAccounting from '../../api/ReadAccounting.ts';
import type ReadBudget from '../../api/ReadBudget.ts';
import TraversalAperture from '../../api/TraversalAperture.ts';
import type WarpReadRequest from '../../api/WarpReadRequest.ts';
import type ObservationReceipts from './ObservationReceipts.ts';
import type ReadPageSessions from './ReadPageSessions.ts';

/** What one page of a session needs besides the session: its page size, its grant, and where its receipts and continuation go. */
export type SessionPageRun = {
  readonly pageSize: PageSize;
  /** The budget access granted this page; on a resume, the new grant, not the first. */
  readonly grant: ReadBudget;
  readonly sessions: ReadPageSessions;
  readonly receipt: ObservationReceipts;
  readonly reportDefect: (error: Error) => void;
};

type ReadPageSessionFields = {
  readonly retainedRevision?: string | null;
  readonly request: WarpReadRequest;
  readonly budget: ReadBudget;
  readonly spent: ReadAccounting;
};

/**
 * One paged read between two pages (#1052): the bindings every page shares (the first page's
 * request and its granted budget) and what the pages so far spent. Each kind of paged read
 * adds where its next page starts and how it reads a page. All pages read at the first page's
 * basis. The first grant's budget is the cap of the whole session: a later page's grant can
 * narrow that page, but never resets or extends the session.
 */
export default abstract class ReadPageSession {
  readonly retainedRevision: string | null;
  readonly request: WarpReadRequest;
  readonly budget: ReadBudget;
  readonly spent: ReadAccounting;

  protected constructor(fields: ReadPageSessionFields) {
    this.retainedRevision = fields.retainedRevision ?? null;
    this.request = fields.request;
    this.budget = fields.budget;
    this.spent = fields.spent;
  }

  /** The records the session may still read. */
  remainingRecords(): number {
    return this.#recordAllowance(this.budget) - this.spent.records;
  }

  /**
   * The records one page may read under `grant`, the grant access gave that page: the smaller
   * of its `records` limit and what the session has left. A continuation preserves progress,
   * not permission: a narrower grant caps the page, and a wider one does not extend the session.
   */
  pageRecordLimit(grant: ReadBudget): number {
    return Math.min(this.#recordAllowance(grant), this.remainingRecords());
  }

  /**
   * Whether `grant`, not the session remainder, limits a page: its `records` limit is below
   * what the session has left. A page that such a grant stops can continue under a wider one.
   */
  grantLimits(grant: ReadBudget): boolean {
    return this.#recordAllowance(grant) < this.remainingRecords();
  }

  /** Each inventory tally or index record costs one unit of work, including buffered heads read on prior pages. */
  #recordAllowance(budget: ReadBudget): number {
    return this.request.question === EntityInventoryQuestion.NAME ? Math.min(budget.records, budget.work) : budget.records;
  }

  /**
   * Whether a resumed request asks the same question, as the same observer, for the same
   * purpose. A traversal's aperture and a selection are part of their question: a resume
   * cannot change the origin, depth, direction or labels, or what each selected element must show.
   */
  binds(request: WarpReadRequest): boolean {
    const first = this.request;
    return sameReadScope(request, first)
      && request.retention === first.retention
      && request.question === first.question
      && sameTarget(request, first);
  }

  /** The next page of this session. */
  abstract releasePin(sessions: ReadPageSessions): Promise<void>;

  abstract execution(run: SessionPageRun): OpticExecution;
}

function sameTarget(request: WarpReadRequest, first: WarpReadRequest): boolean {
  return request.subject === first.subject
    && TraversalAperture.same(request.aperture, first.aperture)
    && PresenceCriteria.same(request.selection, first.selection);
}

function sameReadScope(request: WarpReadRequest, first: WarpReadRequest): boolean {
  return request.graph === first.graph && request.strandId === first.strandId
    && request.observer.toString() === first.observer.toString() && request.purpose.toString() === first.purpose.toString();
}
