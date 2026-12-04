import WarpError from '../../errors/WarpError.ts';
import { requireWriteCommit } from './WriteCommitText.ts';

/**
 * The attempt is known not to have published, for `cause`, such as `stale-predecessor`. When the
 * writer's chain was the evidence, `successor` names the other patch that took the attempt's
 * place after its predecessor, so a later ask can check that evidence again (#1074 review F-11).
 * A cause is kept whole, however long (review F-34): it counts toward its record's encoded size,
 * which the journal's per-record limit bounds.
 */
export default class UnpublishedWriteOutcome {
  readonly cause: string;
  readonly successor: string | null;

  constructor(cause: string, successor: string | null = null) {
    if (cause.length === 0) {
      throw new WarpError('An unpublished write outcome names its cause', 'E_WRITE_OUTCOME');
    }
    if (successor !== null) {
      requireWriteCommit(successor, 'The successor of an unpublished write outcome');
    }
    this.cause = cause;
    this.successor = successor;
    Object.freeze(this);
  }
}
