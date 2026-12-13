import type { OpticExecution } from '../../api/OpticObservation.ts';
import type ReadAccounting from '../../api/ReadAccounting.ts';
import type ReadBudget from '../../api/ReadBudget.ts';
import type WarpReadRequest from '../../api/WarpReadRequest.ts';
import PageExecution from './PageExecution.ts';
import ReadPageSession, { type SessionPageRun } from './ReadPageSession.ts';
import type ReadPageSessions from './ReadPageSessions.ts';
import type ReadPager from './ReadPager.ts';

type PagerSessionFields<Position> = {
  readonly retainedRevision?: string | null;
  readonly request: WarpReadRequest;
  readonly budget: ReadBudget;
  readonly spent: ReadAccounting;
  readonly cursor: Position;
  readonly pager: ReadPager<Position>;
};

/**
 * A paged read whose pages a `ReadPager` reads (#1052): edges around a node, or a traversal.
 * It adds to the session where the next page starts and the pager, which holds the basis and
 * any state the pages share, such as a traversal's table of nodes to expand.
 */
export default class PagerSession<Position> extends ReadPageSession {
  readonly cursor: Position;
  readonly pager: ReadPager<Position>;

  constructor(fields: PagerSessionFields<Position>) {
    super(fields);
    this.cursor = fields.cursor;
    this.pager = fields.pager;
    Object.freeze(this);
  }

  /** The session after one more page, which spent `spent` in total and stopped at `cursor`. */
  next(spent: ReadAccounting, cursor: Position): PagerSession<Position> {
    return new PagerSession({ retainedRevision: this.retainedRevision, request: this.request, budget: this.budget, spent, cursor, pager: this.pager });
  }

  releasePin(sessions: ReadPageSessions): Promise<void> {
    return sessions.release(this.pager);
  }

  execution(run: SessionPageRun): OpticExecution {
    return new PageExecution({ ...run, session: this });
  }
}
