import type LogFields from '../types/log/LogFields.ts';
import WarpError from './WarpError.ts';

interface PersistenceErrorOptions {
  readonly cause?: Error;
  readonly context?: LogFields;
}

/**
 * Typed error codes for persistence adapter boundary failures.
 *
 * Replaces generic `Error` throws with machine-readable codes so callers
 * can branch on `err.code` instead of brittle `err.message.includes()`.
 *
 * ## Error Codes
 *
 * | Code | Description |
 * |------|-------------|
 * | `E_MISSING_OBJECT` | Stored object (commit, blob, tree) does not exist |
 * | `E_REF_NOT_FOUND` | Ref does not resolve to any object |
 * | `E_REF_IO` | Ref update/delete failed (lock contention, permission, etc.) |
 * | `E_CURSOR_RETENTION` | git-cas declined durable cursor retention |
 * | `E_CURSOR_CORRUPT` | Retained cursor metadata is malformed |
 */
export default class PersistenceError extends WarpError {
  /** Stored object (commit, blob, tree) does not exist. */
  static readonly E_MISSING_OBJECT = 'E_MISSING_OBJECT';

  /** Ref does not resolve to any object. */
  static readonly E_REF_NOT_FOUND = 'E_REF_NOT_FOUND';

  /** Ref update/delete failed (lock contention, permission, etc.). */
  static readonly E_REF_IO = 'E_REF_IO';

  /** git-cas declined durable cursor retention. */
  static readonly E_CURSOR_RETENTION = 'E_CURSOR_RETENTION';

  /** Retained cursor metadata is malformed. */
  static readonly E_CURSOR_CORRUPT = 'E_CURSOR_CORRUPT';

  declare cause: Error | undefined;

  constructor(message: string, code: string, options: PersistenceErrorOptions = {}) {
    super(message, code, options.context ? { context: options.context } : {});
    if (options.cause) {
      this.cause = options.cause;
    }
  }
}
