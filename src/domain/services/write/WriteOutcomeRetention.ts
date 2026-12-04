import WarpError from '../../errors/WarpError.ts';

/**
 * How much finalized evidence one graph-local journal keeps (#1074 decision A). Retention ages
 * through events, not time: the journal keeps the `records` most recently finalized outcomes,
 * ordered by finalization sequence, and never more than `bytes` of them. Pending attempts count
 * against neither bound. All three are internal policy constants, not protocol invariants.
 */
export default class WriteOutcomeRetention {
  readonly records: number;
  /** The most bytes one encoded finalized record may hold; a write whose record could exceed it is refused before it publishes. */
  readonly recordBytes: number;
  /** The most bytes all retained finalized records may hold together. */
  readonly bytes: number;

  /**
   * One record at the per-record limit always fits the byte budget, so retention can make room for
   * any admitted record by evicting older finalized ones, however many attempts finalize at once.
   */
  constructor(fields: { readonly records: number; readonly recordBytes: number; readonly bytes: number }) {
    for (const value of [fields.records, fields.recordBytes, fields.bytes]) {
      if (!Number.isSafeInteger(value) || value < 1) {
        throw new WarpError('A write outcome retention bound is a positive safe integer', 'E_WRITE_OUTCOME_RETENTION');
      }
    }
    if (fields.bytes < fields.recordBytes) {
      throw new WarpError('A write outcome byte budget holds at least one record at the per-record limit', 'E_WRITE_OUTCOME_RETENTION');
    }
    this.records = fields.records;
    this.recordBytes = fields.recordBytes;
    this.bytes = fields.bytes;
    Object.freeze(this);
  }

  /** True while the oldest finalization must go: more records, or more bytes, than this policy keeps. */
  exceededBy(retained: { readonly records: number; readonly bytes: number }): boolean {
    return retained.records > this.records || retained.bytes > this.bytes;
  }

  admits(recordBytes: number): boolean {
    return recordBytes <= this.recordBytes;
  }
}

/** Every graph-local journal keeps its 4,096 most recently finalized outcomes (#1074 decision A). */
export const WRITE_OUTCOME_RECORDS = 4096;
/** ... and at most 256 MiB of them. Larger records leave room for fewer, and the oldest go first. */
export const WRITE_OUTCOME_BYTES = 256 * 1024 * 1024;
