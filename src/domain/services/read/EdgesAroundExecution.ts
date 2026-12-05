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
 * to tell continued from complete. Read-ahead spends zero records if another edge position is already available.
 * Otherwise the pager charges two reads together when entering a direction, one for its hash root and one for its
 * ordinal root, including when both are absent. It charges one for each ordered child opened, each hash child opened
 * on a cache miss, each bitmap block opened, and each address page it has yet to read on that page. A direction keeps
 * up to 64 hash children for that page. An empty mask can advance the walk to another directory entry without
 * opening a block for the empty chunk. A member whose address page supplies no incident edge is corrupt, so the
 * pager fails at that member. The available record grant bounds read-ahead. A page that spends its full
 * session budget ends budget-exhausted if it needs another record, and can complete if it needs none. Every receipt
 * carries the session's aggregate up to and including this page.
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
