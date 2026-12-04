import CompleteCoverage from '../../api/CompleteCoverage.ts';
import GrantLimitedContinuedCoverage from '../../api/GrantLimitedContinuedCoverage.ts';
import type EdgesAroundQuestion from '../../api/EdgesAroundQuestion.ts';
import type OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import type { OpticExecution } from '../../api/OpticObservation.ts';
import type OpticReceipt from '../../api/OpticReceipt.ts';
import PageSizeContinuedCoverage from '../../api/PageSizeContinuedCoverage.ts';
import type ReadAccounting from '../../api/ReadAccounting.ts';
import type ReadBudget from '../../api/ReadBudget.ts';
import ConeNeighbourhoodCursor from './ConeNeighbourhoodCursor.ts';
import ConeNeighbourhoodPager, { type NeighbourhoodPageEnd } from './ConeNeighbourhoodPager.ts';
import type ObservationReceipts from './ObservationReceipts.ts';
import ReadBudgetStop from './ReadBudgetStop.ts';
import ReadMeter from './ReadMeter.ts';
import readOperationalFailure from './ReadOperationalFailure.ts';
import type ReadPageSession from './ReadPageSession.ts';
import type ReadPageSessions from './ReadPageSessions.ts';

/** Edge readings emit no value, so a page of them emits no bytes. */
const EDGE_PAGE_BYTES = 0;

type EdgesAroundRun = {
  readonly question: EdgesAroundQuestion;
  /** The budget access granted this page; on a resume, the new grant, not the first. */
  readonly grant: ReadBudget;
  readonly session: ReadPageSession;
  readonly sessions: ReadPageSessions;
  readonly receipt: ObservationReceipts;
  readonly reportDefect: (error: Error) => void;
};

/**
 * One page of an edges-around read (#1052). It reads at the session's basis, within the smaller
 * of this page's granted `records` and what is left of the session's first grant: a
 * continuation preserves progress, not permission. It reads one edge record for each reached adjacency
 * member and each edge that member names, not one for each edge. A page that stops at its size
 * with positions left completes with `PageSizeContinuedCoverage`; a page that reaches
 * the end completes with `CompleteCoverage`. A page whose next record passes its own grant's
 * limit, while the session still has more records left, completes with
 * `GrantLimitedContinuedCoverage` at the position after the last one it finished, so a resume under a wider
 * grant loses and repeats no edge. A page whose next record passes what the session has left
 * ends budget-exhausted, with no continuation. After a page emits its full size, it walks on to the next edge position
 * to tell continued from complete. That read-ahead has no fixed bound, and it charges every record it reads. It is 0
 * when the last edge's member names another edge, or when the last edge is the last `in` member, because the tail is
 * the last leaf. Otherwise the walk reads, in order and only until it reaches a member that names an edge: the `in`
 * root and tail when the `out` walk ends (2 records, and nothing more when the node has no `in` directory); each listed
 * leaf it enters (1); each block (1); and each member's address page (1, or 0 when this page already read it). So it is
 * 0 to 2 within one leaf, 2 or 3 into the next listed leaf, and 2 to 5 into the `in` directory: 2 with no `in`
 * directory, then 3 or 4 without a root and 4 or 5 with one. A listed leaf whose entries mark no live block, and a
 * member that names no edge of the index, add the records the walk reads for them. So with a budget of exactly the full page's records, the page ends
 * budget-exhausted, with no continuation, when its read-ahead needs a record, and completes when
 * it needs none. Every receipt carries the session's aggregate up to and including this page.
 */
export default class EdgesAroundExecution implements OpticExecution {
  readonly #run: EdgesAroundRun;
  readonly #meter: ReadMeter;
  readonly reportDefect: (error: Error) => void;

  constructor(run: EdgesAroundRun) {
    this.#run = run;
    this.#meter = new ReadMeter(run.session.pageRecordLimit(run.grant));
    this.reportDefect = run.reportDefect;
    Object.freeze(this);
  }

  cancelled(): OpticReceipt {
    return this.#run.receipt.cancelled(this.#meter.spent, { aggregate: this.#aggregate() });
  }

  failed(cause: string): OpticReceipt {
    return this.#run.receipt.failed(cause, { records: this.#meter.spent, aggregate: this.#aggregate() });
  }

  async *readings(): AsyncGenerator<OpticEdgeReading, OpticReceipt, undefined> {
    const { question, session } = this.#run;
    const pager = new ConeNeighbourhoodPager({ cone: session.cone, basis: session.basis, subject: question.subject });
    try {
      return this.#settled(yield* pager.page(session.cursor, question.pageSize.records, this.#meter));
    } catch (error) {
      const cause = error instanceof Error ? readOperationalFailure(error, 'reading') : null;
      if (cause === null) { throw error; }
      return this.failed(cause);
    }
  }

  #aggregate(): ReadAccounting {
    return this.#run.session.spent.withPage({ records: this.#meter.spent, bytes: EDGE_PAGE_BYTES });
  }

  #settled(end: NeighbourhoodPageEnd): OpticReceipt {
    const { receipt, session, sessions } = this.#run;
    const aggregate = this.#aggregate();
    if (end instanceof ReadBudgetStop) {
      if (!session.grantLimits(this.#run.grant)) {
        return receipt.exhausted(this.#meter.spent, aggregate);
      }
      const continuation = sessions.issue(session.next(aggregate, end.resume));
      const coverage = new GrantLimitedContinuedCoverage({ continuation, recordLimit: this.#run.grant.records });
      return receipt.completed(this.#meter.spent, { aggregate, coverage });
    }
    if (end instanceof ConeNeighbourhoodCursor) {
      const continuation = sessions.issue(session.next(aggregate, end));
      const coverage = new PageSizeContinuedCoverage({ continuation, pageSize: this.#run.question.pageSize });
      return receipt.completed(this.#meter.spent, { aggregate, coverage });
    }
    return receipt.completed(this.#meter.spent, { aggregate, coverage: CompleteCoverage.INSTANCE });
  }
}
