import WarpError, { type WarpErrorOptions } from './WarpError.ts';

/** Base error class for bitmap index operations. */
export default class IndexError extends WarpError {
  /** A logical index edge lookup got a direction that is neither `out` nor `in`. */
  static readonly E_INDEX_INVALID_DIRECTION = 'E_INDEX_INVALID_DIRECTION';

  constructor(message: string, options: WarpErrorOptions = {}) {
    super(message, 'INDEX_ERROR', options);
  }
}
