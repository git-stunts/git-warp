import CompleteCoverage from '../../api/CompleteCoverage.ts';
import GrantLimitedContinuedCoverage from '../../api/GrantLimitedContinuedCoverage.ts';
import type OpticEdgeReading from '../../api/OpticEdgeReading.ts';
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

/** Edge readings emit no value, so a page of them emits no bytes. */
const EDGE_PAGE_BYTES = 0;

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
 * size, an edges-around page walks on to the next member to tell continued from complete. That
 * read-ahead is 0 to 4 records. It is 4 when the last edge ends a full `out` directory page: the
 * walk reads the empty last `out` page that such a directory keeps, the first `in` directory
 * page, its first block and that member's address page. It is 0 when the last edge's member
 * names another edge, or when the last edge ends a non-full `in` directory page. So with a
 * budget of exactly the full page's records, the page ends budget-exhausted, with no
 * continuation, when its read-ahead needs a record, and completes when it needs none. A
 * traversal page reads ahead the same way to the end of the node it is expanding, and continues
 * at the next node without reading it. Every receipt carries the session's aggregate up to and
 * including this page.
 */
export default class PageExecution<Position> implements OpticExecution {
  readonly #run: PageRun<Position>;
  readonly #meter: ReadMeter;
  readonly reportDefect: (error: Error) => void;

  constructor(run: PageRun<Position>) {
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
    const { session, pageSize } = this.#run;
    try {
      return this.#settled(yield* session.pager.page(session.cursor, pageSize.records, this.#meter));
    } catch (error) {
      const cause = error instanceof Error ? readOperationalFailure(error, 'reading') : null;
      if (cause === null) { throw error; }
      return this.failed(cause);
    }
  }

  #aggregate(): ReadAccounting {
    return this.#run.session.spent.withPage({ records: this.#meter.spent, bytes: EDGE_PAGE_BYTES });
  }

  #settled(end: PageEnd<Position>): OpticReceipt {
    const { receipt, session, sessions, grant, pageSize } = this.#run;
    const aggregate = this.#aggregate();
    if (ReadBudgetStop.stopped(end)) {
      if (!session.grantLimits(grant)) {
        return receipt.exhausted(this.#meter.spent, aggregate);
      }
      const continuation = sessions.issue(session.next(aggregate, end.resume));
      const coverage = new GrantLimitedContinuedCoverage({ continuation, recordLimit: grant.records });
      return receipt.completed(this.#meter.spent, { aggregate, coverage });
    }
    if (end instanceof CompleteCoverage) {
      return receipt.completed(this.#meter.spent, { aggregate, coverage: CompleteCoverage.INSTANCE });
    }
    const continuation = sessions.issue(session.next(aggregate, end));
    const coverage = new PageSizeContinuedCoverage({ continuation, pageSize });
    return receipt.completed(this.#meter.spent, { aggregate, coverage });
  }
}
