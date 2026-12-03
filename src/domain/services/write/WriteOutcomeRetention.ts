import WarpError from '../../errors/WarpError.ts';

/**
 * How much finalized evidence one graph-local journal keeps (#1074 decision A). Retention ages
 * through events, not time: the journal keeps the `records` most recently finalized outcomes,
 * ordered by finalization sequence, and never more than `bytes`. Pending attempts count against
 * neither bound. Both are internal policy constants, not protocol invariants.
 */
export default class WriteOutcomeRetention {
  readonly records: number;
  /** The most bytes one encoded finalized record may hold; a larger one is refused, never truncated. */
  readonly recordBytes: number;

  constructor(fields: { readonly records: number; readonly recordBytes: number }) {
    for (const value of [fields.records, fields.recordBytes]) {
      if (!Number.isSafeInteger(value) || value < 1) {
        throw new WarpError('A write outcome retention bound is a positive safe integer', 'E_WRITE_OUTCOME_RETENTION');
      }
    }
    this.records = fields.records;
    this.recordBytes = fields.recordBytes;
    Object.freeze(this);
  }

  /** The byte budget: every retained record at the largest size one may have. */
  get bytes(): number {
    return this.records * this.recordBytes;
  }

  /** True while the oldest finalization must go: more records, or more bytes, than this policy keeps. */
  exceededBy(retained: { readonly records: number; readonly bytes: number }): boolean {
    return retained.records > this.records || retained.bytes > this.bytes;
  }

  admits(recordBytes: number): boolean {
    return recordBytes <= this.recordBytes;
  }
}

/**
 * Every graph-local journal keeps its 4,096 most recently finalized outcomes (#1074 decision A),
 * each at most `WRITE_OUTCOME_RECORD_BYTES` (64 KiB), so at most 256 MiB. The largest record the
 * write suites save is about 1 KiB; 64 KiB leaves room for large intent sequences and races.
 */
export const WRITE_OUTCOME_RECORD_BYTES = 64 * 1024;
export const WRITE_OUTCOME_RETENTION = new WriteOutcomeRetention({ records: 4096, recordBytes: WRITE_OUTCOME_RECORD_BYTES });
