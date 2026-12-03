import WarpError from '../../errors/WarpError.ts';

/** The attempt is known not to have published, for `cause`, such as `stale-predecessor`. */
export default class UnpublishedWriteOutcome {
  readonly cause: string;

  constructor(cause: string) {
    if (cause.length === 0) {
      throw new WarpError('An unpublished write outcome names its cause', 'E_WRITE_OUTCOME');
    }
    this.cause = cause;
    Object.freeze(this);
  }
}
