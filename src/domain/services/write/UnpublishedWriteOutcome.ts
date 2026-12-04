import WarpError from '../../errors/WarpError.ts';
import { textEncode } from '../../utils/bytes.ts';
import { requireWriteCommit } from './WriteCommitText.ts';

/**
 * The most UTF-8 bytes a kept cause may hold, so the finalized record of any admitted write has a
 * known largest size before it publishes (#1074 review F-3).
 */
export const WRITE_OUTCOME_CAUSE_BYTES = 1024;

/**
 * The attempt is known not to have published, for `cause`, such as `stale-predecessor`. When the
 * writer's chain was the evidence, `successor` names the other patch that took the attempt's
 * place after its predecessor, so a later ask can check that evidence again (#1074 review F-11).
 */
export default class UnpublishedWriteOutcome {
  readonly cause: string;
  readonly successor: string | null;

  constructor(cause: string, successor: string | null = null) {
    if (!UnpublishedWriteOutcome.holds(cause)) {
      throw new WarpError(`An unpublished write outcome names its cause in 1 to ${String(WRITE_OUTCOME_CAUSE_BYTES)} bytes`, 'E_WRITE_OUTCOME');
    }
    if (successor !== null) {
      requireWriteCommit(successor, 'The successor of an unpublished write outcome');
    }
    this.cause = cause;
    this.successor = successor;
    Object.freeze(this);
  }

  /** Whether `cause` fits an outcome: not empty, and within the cause limit. */
  static holds(cause: string): boolean {
    const bytes = textEncode(cause).length;
    return bytes > 0 && bytes <= WRITE_OUTCOME_CAUSE_BYTES;
  }
}
