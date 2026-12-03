import OpticError from '../errors/OpticError.ts';

export type OpticReceiptStatus = 'completed' | 'cancelled' | 'refused' | 'failed' | 'budget-exhausted';

/** What every terminal receipt names: the read it ends and the records it read. */
export type OpticReceiptFields = {
  readonly graph: string;
  readonly observer: string;
  readonly purpose: string;
  readonly question: string;
  readonly records: number;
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

function validateRecords(records: number): void {
  if (!Number.isSafeInteger(records) || records < 0) {
    throw new OpticError('An optic receipt needs a non-negative integer record count');
  }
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

  /** Each subclass freezes itself after its own fields are set. */
  protected constructor(fields: OpticReceiptFields, cause: string | null) {
    validateIdentityFields(fields);
    validateRecords(fields.records);
    this.graph = fields.graph;
    this.observer = fields.observer;
    this.purpose = fields.purpose;
    this.question = fields.question;
    this.cause = cause;
    this.records = fields.records;
  }

  /** The reason an incomplete receipt carries: a non-empty string. */
  protected static requireCause(cause: string): string {
    if (typeof cause !== 'string' || cause.length === 0) {
      throw new OpticError('A receipt that ends a read without an answer needs a non-empty cause');
    }
    return cause;
  }
}
