import type ReadAccounting from '../../api/ReadAccounting.ts';

/**
 * Why a resumed page is refused (#1052), and what its session spent before the refusal. The
 * spent total is null when no session of this Warp is known for the continuation.
 */
export default class ReadPageRefusal {
  readonly cause: string;
  readonly spent: ReadAccounting | null;

  constructor(cause: string, spent: ReadAccounting | null) {
    this.cause = cause;
    this.spent = spent;
    Object.freeze(this);
  }
}
