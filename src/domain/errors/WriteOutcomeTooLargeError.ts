import WarpError from './WarpError.ts';

/**
 * A finalized write attempt record encodes to more bytes than retention admits for one record
 * (#1074 decision A). The journal refuses it whole and never truncates it: the attempt stays a
 * pending recovery obligation, which retention never evicts, and a later ask recomputes its answer.
 */
export default class WriteOutcomeTooLargeError extends WarpError {
  readonly attempt: string;
  readonly bytes: number;
  readonly limit: number;

  constructor(fields: { readonly attempt: string; readonly bytes: number; readonly limit: number }) {
    super(
      `The finalized record of write attempt ${fields.attempt} encodes to ${String(fields.bytes)} bytes, over the ${String(fields.limit)}-byte limit for one retained outcome`,
      'E_WRITE_OUTCOME_TOO_LARGE',
      { context: { attempt: fields.attempt, bytes: fields.bytes, limit: fields.limit } },
    );
    this.attempt = fields.attempt;
    this.bytes = fields.bytes;
    this.limit = fields.limit;
  }
}
