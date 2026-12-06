import {
  IndeterminateWriteReceipt,
  RetainedWriteReceipt,
  UnpublishedWriteReceipt,
  UnretainedWriteReceipt,
  type WriteReceipt,
} from '../../index.ts';

/**
 * What a witness compares of one write receipt, in a form a child process can print and its parent
 * can read back: the receipt class, the commit it names, the attempt it names, its cause or
 * requirement, and the Coordinate text of a retained receipt.
 */
export default class WriteReceiptSummary {
  readonly kind: string;
  readonly commit: string | null;
  readonly attempt: string | null;
  readonly detail: string | null;
  readonly coordinate: string | null;

  constructor(fields: {
    readonly kind: string;
    readonly commit: string | null;
    readonly attempt: string | null;
    readonly detail: string | null;
    readonly coordinate: string | null;
  }) {
    this.kind = fields.kind;
    this.commit = fields.commit;
    this.attempt = fields.attempt;
    this.detail = fields.detail;
    this.coordinate = fields.coordinate;
    Object.freeze(this);
  }

  static of(receipt: WriteReceipt | null): WriteReceiptSummary {
    if (receipt instanceof RetainedWriteReceipt) {
      return new WriteReceiptSummary({
        kind: 'retained', commit: receipt.publication.toString(), attempt: null, detail: null, coordinate: receipt.coordinate.toString(),
      });
    }
    if (receipt instanceof UnretainedWriteReceipt) {
      return new WriteReceiptSummary({ kind: 'unretained', commit: receipt.publication.toString(), attempt: receipt.attempt, detail: receipt.retention, coordinate: null });
    }
    if (receipt instanceof IndeterminateWriteReceipt) {
      return new WriteReceiptSummary({
        kind: 'indeterminate', commit: receipt.publication?.toString() ?? null, attempt: receipt.attempt, detail: receipt.requirement, coordinate: null,
      });
    }
    if (receipt instanceof UnpublishedWriteReceipt) {
      return new WriteReceiptSummary({ kind: 'unpublished', commit: null, attempt: null, detail: receipt.cause, coordinate: null });
    }
    return new WriteReceiptSummary({ kind: 'none', commit: null, attempt: null, detail: null, coordinate: null });
  }

  /** The plain fields, for printing and for `toEqual`. */
  plain(): { kind: string; commit: string | null; attempt: string | null; detail: string | null; coordinate: string | null } {
    return { kind: this.kind, commit: this.commit, attempt: this.attempt, detail: this.detail, coordinate: this.coordinate };
  }
}
