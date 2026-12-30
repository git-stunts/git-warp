import WarpError from './WarpError.ts';

/**
 * A write could not read the graph's patch history, or open its writer's runtime host, because a
 * host failure that a retry can clear stopped it (#1111). It is not corruption and not a defect.
 * Nothing was reserved or published. The failure the write met is its `cause`.
 */
export default class WriteHistoryUnavailableError extends WarpError {
  static readonly CODE = 'E_WRITE_HISTORY_UNAVAILABLE';

  declare cause: Error;

  constructor(operation: string, cause: Error) {
    super(`A write could not ${operation}: ${cause.message}`, WriteHistoryUnavailableError.CODE, { context: { operation } });
    this.cause = cause;
  }
}
