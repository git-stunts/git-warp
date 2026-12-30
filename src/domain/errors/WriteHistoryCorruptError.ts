import WarpError from './WarpError.ts';

/**
 * A write met patch history that does not decode or is malformed, while it opened its basis or
 * read its premise (#1079, #1111). Materializing cannot repair it, so the write rejects instead
 * of offering that repair. The failure the write met is its `cause`.
 */
export default class WriteHistoryCorruptError extends WarpError {
  declare cause: WarpError;

  constructor(cause: WarpError) {
    super(`A write met corrupt patch history: ${cause.message}`, 'E_WRITE_HISTORY_CORRUPT', { context: { code: cause.code } });
    this.cause = cause;
  }
}
