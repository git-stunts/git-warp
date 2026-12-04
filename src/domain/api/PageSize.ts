import PageSizeError from '../errors/PageSizeError.ts';

const DEFAULT_PAGE_RECORDS = 64;

/**
 * How many readings one page of a pageable question emits (#1052): a positive safe integer.
 * One `read()` emits at most one page.
 */
export default class PageSize {
  /** The page size a pageable question uses when the query sets none. */
  static readonly DEFAULT: PageSize = new PageSize(DEFAULT_PAGE_RECORDS);

  readonly records: number;

  private constructor(records: number) {
    if (!Number.isSafeInteger(records) || records <= 0) {
      throw new PageSizeError('A page size needs a positive safe integer number of readings');
    }
    this.records = records;
    Object.freeze(this);
  }

  static of(records: number): PageSize {
    return new PageSize(records);
  }
}
