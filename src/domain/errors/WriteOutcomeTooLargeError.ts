import WarpError from './WarpError.ts';

/**
 * A write attempt record could encode, once finalized, to more bytes than retention admits for one
 * record (#1074 decision A, review F-3). The journal refuses it at `save`, before anything is
 * saved, reserved or published, and never truncates it. `bytes` is the largest size its finalized
 * record could have. A finalization that still meets the limit leaves the attempt pending.
 */
export default class WriteOutcomeTooLargeError extends WarpError {
  readonly attempt: string;
  readonly bytes: number;
  readonly limit: number;

  constructor(fields: { readonly attempt: string; readonly bytes: number; readonly limit: number }) {
    super(
      `The finalized record of write attempt ${fields.attempt} could encode to ${String(fields.bytes)} bytes, over the ${String(fields.limit)}-byte limit for one retained outcome`,
      'E_WRITE_OUTCOME_TOO_LARGE',
      { context: { attempt: fields.attempt, bytes: fields.bytes, limit: fields.limit } },
    );
    this.attempt = fields.attempt;
    this.bytes = fields.bytes;
    this.limit = fields.limit;
  }
}
