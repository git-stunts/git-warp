import type EntityAdmission from '../../api/EntityAdmission.ts';
import CompletedObservationReceipt from '../../api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../api/ContinuedCoverage.ts';
import CompleteCoverage from '../../api/CompleteCoverage.ts';
import GrantLimitedContinuedCoverage from '../../api/GrantLimitedContinuedCoverage.ts';
import type OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import type OpticReading from '../../api/OpticReading.ts';
import type { OpticExecution } from '../../api/OpticObservation.ts';
import type OpticReceipt from '../../api/OpticReceipt.ts';
import PageSizeContinuedCoverage from '../../api/PageSizeContinuedCoverage.ts';
import type ReadAccounting from '../../api/ReadAccounting.ts';
import type PagerSession from './PagerSession.ts';
import ReadBudgetStop from './ReadBudgetStop.ts';
import ReadMeter from './ReadMeter.ts';
import readOperationalFailure from './ReadOperationalFailure.ts';
import type { SessionPageRun } from './ReadPageSession.ts';
import type { PageEnd } from './ReadPager.ts';

type PageRun<Position> = SessionPageRun & { readonly session: PagerSession<Position> };

/**
 * One page of a paged read (#1052): edges around a node, or a traversal. It reads at the
 * session's basis, within the smaller of this page's granted `records` and what is left of the
 * session's first grant: a continuation preserves progress, not permission. A page that stops
 * at its size with positions left completes with `PageSizeContinuedCoverage`; a page that
 * reaches the end completes with `CompleteCoverage`. A page whose next record passes its own
 * grant's limit, while the session still has more records left, completes with
 * `GrantLimitedContinuedCoverage` at the position after the last one it finished, so a resume
 * under a wider grant loses and repeats no edge. A page whose next record passes what the
 * session has left ends budget-exhausted, with no continuation. After a page emits its full
 * size, an edges-around page walks on to the next edge position to tell continued from complete.
 * Read-ahead spends zero records when another edge position is already available. Entering a
 * direction charges its hash and ordinal roots together, even when both are absent. The pager
 * charges each ordered child, each uncached hash child, each bitmap block and each address page
 * it opens. A direction caches up to 64 hash children per page. An empty mask skips the block.
 * A member whose address page has no incident edge is corrupt. The remaining record budget
 * bounds read-ahead. With no records left, a page can complete if it needs no further read. A
 * traversal page reads ahead the same way to the end of the node it is expanding, and continues
 * at the next node without reading it. Every receipt carries the session's aggregate up to and
 * including this page.
 */
export default class PageExecution<Position> implements OpticExecution {
  readonly #run: PageRun<Position>;
  readonly #meter: ReadMeter;
  #isCancelled = ReadMeter.NEVER_CANCELLED;
  readonly reportDefect: (error: Error) => void;

  constructor(run: PageRun<Position>) {
    this.#run = run;
    this.#meter = new ReadMeter(run.session.pageRecordLimit(run.grant), Math.min(run.grant.bytes, run.session.budget.bytes - run.session.spent.bytes), () => this.#isCancelled());
    this.reportDefect = run.reportDefect;
    Object.freeze(this);
  }

  async releaseAfter(receipt: OpticReceipt): Promise<void> {
    if (receipt instanceof CompletedObservationReceipt && receipt.coverage instanceof ContinuedCoverage) { return; }
    await this.#run.sessions.release(this.#run.session.pager);
  }

  cancelled(): OpticReceipt {
    return this.#run.receipt.cancelled(this.#meter.spent, { aggregate: this.#aggregate(), bytes: this.#meter.bytes });
  }

  failed(cause: string): OpticReceipt {
    return this.#run.receipt.failed(cause, { records: this.#meter.spent, aggregate: this.#aggregate(), bytes: this.#meter.bytes });
  }

  async *readings(cancelled: () => boolean): AsyncGenerator<OpticReading | OpticEdgeReading | EntityAdmission, OpticReceipt, undefined> {
    this.#isCancelled = cancelled;
    const { session, pageSize } = this.#run;
    try {
      const end = yield* session.pager.page(session.cursor, pageSize.records, this.#meter);
      return cancelled() ? this.cancelled() : this.#settled(end);
    } catch (error) {
      const cause = error instanceof Error ? readOperationalFailure(error, 'reading') : null;
      if (cause === null) { throw error; }
      return this.failed(cause);
    }
  }

  #aggregate(): ReadAccounting {
    return this.#run.session.spent.withPage({ records: this.#meter.spent, bytes: this.#meter.bytes });
  }

  #settled(end: PageEnd<Position>): OpticReceipt {
    const { receipt, session, sessions, grant, pageSize } = this.#run;
    const aggregate = this.#aggregate();
    if (ReadBudgetStop.stopped(end)) {
      if (this.#meter.byteExhausted || !session.grantLimits(grant)) {
        return receipt.exhausted(this.#meter.spent, aggregate, this.#meter.bytes);
      }
      const continuation = sessions.issue(session.next(aggregate, end.resume));
      const coverage = new GrantLimitedContinuedCoverage({ continuation, recordLimit: session.pageRecordLimit(grant) });
      return receipt.completed(this.#meter.spent, { aggregate, bytes: this.#meter.bytes, coverage });
    }
    if (end instanceof CompleteCoverage) {
      return receipt.completed(this.#meter.spent, { aggregate, bytes: this.#meter.bytes, coverage: CompleteCoverage.INSTANCE });
    }
    const continuation = sessions.issue(session.next(aggregate, end));
    const coverage = new PageSizeContinuedCoverage({ continuation, pageSize });
    return receipt.completed(this.#meter.spent, { aggregate, bytes: this.#meter.bytes, coverage });
  }
}
