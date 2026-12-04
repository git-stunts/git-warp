import OpticError from '../errors/OpticError.ts';

type ReadAccountingFields = { readonly pages: number; readonly records: number; readonly bytes: number };

function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * What a paged read has spent across its pages so far (#1052): the pages read, the records
 * read and the bytes charged against the grant. Every receipt of a page carries the total up
 * to and including its own page, so the last receipt of a read that pages to its end holds the
 * aggregate of the whole read. A refused resume reads no page and counts none. When its session
 * is known, it carries the aggregate of the receipt that issued the refused continuation, a
 * snapshot that a later page of the session can exceed. Otherwise it carries the receipt
 * default of one page with zero records and bytes.
 */
export default class ReadAccounting {
  static readonly NONE: ReadAccounting = new ReadAccounting({ pages: 0, records: 0, bytes: 0 });

  readonly pages: number;
  readonly records: number;
  readonly bytes: number;

  constructor(fields: ReadAccountingFields) {
    if (![fields.pages, fields.records, fields.bytes].every(isCount)) {
      throw new OpticError('Read accounting needs non-negative integer pages, records and bytes');
    }
    this.pages = fields.pages;
    this.records = fields.records;
    this.bytes = fields.bytes;
    Object.freeze(this);
  }

  /** Whether this total can include a page that read `records` and charged `bytes`. */
  covers(page: { readonly records: number; readonly bytes: number }): boolean {
    return this.pages >= 1 && this.records >= page.records && this.bytes >= page.bytes;
  }

  /** This total with one more page that read `records` and charged `bytes`. */
  withPage(page: { readonly records: number; readonly bytes: number }): ReadAccounting {
    return new ReadAccounting({ pages: this.pages + 1, records: this.records + page.records, bytes: this.bytes + page.bytes });
  }
}
