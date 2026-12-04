import OpticError from '../errors/OpticError.ts';
import ReadAccounting from './ReadAccounting.ts';

export type OpticReceiptStatus = 'completed' | 'cancelled' | 'refused' | 'failed' | 'budget-exhausted';

/** What every terminal receipt names: the read it ends and the records it read. */
export type OpticReceiptFields = {
  readonly graph: string;
  readonly observer: string;
  readonly purpose: string;
  readonly question: string;
  readonly records: number;
  /** Bytes charged against the grant; zero when omitted. */
  readonly bytes?: number;
  /** The aggregate this receipt reports; one page of this receipt's counts when omitted. */
  readonly aggregate?: ReadAccounting;
};

/** The fields of a receipt that ends a read without answering it. */
export type IncompleteOpticReceiptFields = OpticReceiptFields & {
  /** The policy-safe reason. */
  readonly cause: string;
};

function validateIdentityFields(fields: OpticReceiptFields): void {
  const valid = [fields.graph, fields.observer, fields.purpose, fields.question].every(
    (part) => typeof part === 'string' && part.length > 0,
  );
  if (!valid) {
    throw new OpticError('An optic receipt needs non-empty graph, observer, purpose and question fields');
  }
}

function validateCounts(records: number, bytes: number): void {
  if (![records, bytes].every((count) => Number.isSafeInteger(count) && count >= 0)) {
    throw new OpticError('An optic receipt needs non-negative integer record and byte counts');
  }
}

/** The aggregate of a paged read includes this page, so it is never smaller than the page. */
function aggregateOf(fields: OpticReceiptFields, bytes: number): ReadAccounting {
  const aggregate = fields.aggregate ?? ReadAccounting.NONE.withPage({ records: fields.records, bytes });
  if (!(aggregate instanceof ReadAccounting) || !aggregate.covers({ records: fields.records, bytes })) {
    throw new OpticError('An optic receipt aggregate must be ReadAccounting that includes its own page');
  }
  return aggregate;
}

/**
 * How one read ended (#1052, decision D3). Each terminal status is its own frozen subclass:
 * `CompletedObservationReceipt`, `CancelledObservationReceipt`, `RefusedObservationReceipt`,
 * `FailedObservationReceipt` and `BudgetExhaustedObservationReceipt`. Dispatch on them with
 * `instanceof`. Exactly one terminal result wins, and later cancellation leaves it unchanged.
 * Only a completed receipt claims the question was answered.
 */
export default abstract class OpticReceipt {
  readonly operation: 'observation' = 'observation';
  /** The status name, for display. Branch on the receipt class, not on this name. */
  abstract readonly status: OpticReceiptStatus;
  readonly graph: string;
  readonly observer: string;
  readonly purpose: string;
  readonly question: string;
  /** The policy-safe reason, for any receipt but a completed one. */
  readonly cause: string | null;
  /** Records read before it ended. */
  readonly records: number;
  /**
   * Bytes charged against the grant. A reading is charged before it is delivered, so a read
   * cancelled while the consumer's `next()` is pending can report bytes it never delivered.
   */
  readonly bytes: number;
  /**
   * What the read spent across its pages, up to and including this one. A refused resume
   * counts no page: it reports the aggregate of the receipt that issued its continuation, or
   * one page with zero counts when the continuation's session is not known.
   */
  readonly aggregate: ReadAccounting;

  /** Each subclass freezes itself after its own fields are set. */
  protected constructor(fields: OpticReceiptFields, cause: string | null) {
    const bytes = fields.bytes ?? 0;
    validateIdentityFields(fields);
    validateCounts(fields.records, bytes);
    this.graph = fields.graph;
    this.observer = fields.observer;
    this.purpose = fields.purpose;
    this.question = fields.question;
    this.cause = cause;
    this.records = fields.records;
    this.bytes = bytes;
    this.aggregate = aggregateOf(fields, bytes);
  }

  /** The reason an incomplete receipt carries: a non-empty string. */
  protected static requireCause(cause: string): string {
    if (typeof cause !== 'string' || cause.length === 0) {
      throw new OpticError('A receipt that ends a read without an answer needs a non-empty cause');
    }
    return cause;
  }
}
