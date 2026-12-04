import OpticError from './OpticError.ts';
import type { WarpErrorOptions } from './WarpError.ts';

const PAGE_SIZE_CODE = 'E_PAGE_SIZE';

/** Thrown when a page size is not a positive safe integer, or is not a `PageSize` (#1052). */
export default class PageSizeError extends OpticError {
  constructor(message: string, options: WarpErrorOptions | null = {}) {
    super(message, { ...options, code: options?.code ?? PAGE_SIZE_CODE });
  }
}
