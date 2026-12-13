import BudgetExhaustedObservationReceipt from '../api/BudgetExhaustedObservationReceipt.ts';
import CancelledObservationReceipt from '../api/CancelledObservationReceipt.ts';
import FailedObservationReceipt from '../api/FailedObservationReceipt.ts';
import IndeterminateWriteReceipt from '../api/IndeterminateWriteReceipt.ts';
import type { PublicationStatus } from '../api/PublicationStatus.ts';
import RefusedObservationReceipt from '../api/RefusedObservationReceipt.ts';
import UnpublishedWriteReceipt from '../api/UnpublishedWriteReceipt.ts';
import UnretainedWriteReceipt from '../api/UnretainedWriteReceipt.ts';
import WarpError from './WarpError.ts';

/** Non-retained write receipt carried by `WarpObstructionError`. */
export type ObstructedWriteReceipt =
  | UnretainedWriteReceipt
  | UnpublishedWriteReceipt
  | IndeterminateWriteReceipt;

/** Incomplete Optic read receipt carried by `WarpObstructionError`. */
export type ObstructedObservationReceipt =
  | CancelledObservationReceipt
  | RefusedObservationReceipt
  | FailedObservationReceipt
  | BudgetExhaustedObservationReceipt;

/** Exact obstructing read or non-retained write receipt preserved by `WarpObstructionError`. */
export type ObstructionReceipt =
  | ObstructedWriteReceipt
  | ObstructedObservationReceipt;

/** Stable machine-readable error codes emitted by `WarpObstructionError`. */
export type WarpObstructionCode =
  | 'E_WRITE_UNRETAINED'
  | 'E_WRITE_UNPUBLISHED'
  | 'E_WRITE_INDETERMINATE_PUBLISHED'
  | 'E_WRITE_PUBLICATION_UNKNOWN'
  | 'E_READ_CANCELLED'
  | 'E_READ_REFUSED'
  | 'E_READ_FAILED'
  | 'E_READ_BUDGET_EXHAUSTED';

/** Frozen metadata summary exposed on `WarpObstructionError.context`. */
export type WarpObstructionContext = Readonly<{
  readonly operation: 'write' | 'observation';
  readonly receiptKind: string;
  readonly publicationStatus: PublicationStatus | null;
  readonly reason: string;
}>;

/** Serialized representation of `WarpObstructionError` preserving status and receipt identity. */
export type WarpObstructionErrorJson = Readonly<{
  readonly name: string;
  readonly code: WarpObstructionCode;
  readonly message: string;
  readonly publicationStatus: PublicationStatus | null;
  readonly receiptKind: string;
  readonly receipt: ObstructionReceipt;
  readonly context: WarpObstructionContext;
}>;

type ObstructionClassification = Readonly<{
  readonly code: WarpObstructionCode;
  readonly message: string;
  readonly publicationStatus: PublicationStatus | null;
  readonly context: WarpObstructionContext;
}>;

/**
 * Typed domain error carrying the complete underlying read obstruction or
 * non-retained write receipt (#1453).
 *
 * Exposes `publicationStatus` directly for write failures (`null` for read
 * obstructions) and assigns distinct codes so callers can separate publication
 * uncertainty (unverified publication) from verified `'published'` writes, `'unpublished'`
 * refusals, and read obstructions.
 */
export default class WarpObstructionError extends WarpError {
  override readonly code: WarpObstructionCode;
  override readonly context: WarpObstructionContext;
  readonly receipt: ObstructionReceipt;
  readonly publicationStatus: PublicationStatus | null;

  constructor(receipt: ObstructionReceipt, message?: string) {
    const classified = classifyReceipt(receipt);
    const resolvedMessage = typeof message === 'string' && message.length > 0 ? message : classified.message;
    super(resolvedMessage, classified.code, { context: classified.context });
    this.code = classified.code;
    this.context = classified.context;
    this.receipt = receipt;
    this.publicationStatus = classified.publicationStatus;
    Object.freeze(this);
  }

  /** Serializes error metadata without dropping `publicationStatus` or receipt identity. */
  toJSON(): WarpObstructionErrorJson {
    return Object.freeze({
      name: this.name,
      code: this.code,
      message: this.message,
      publicationStatus: this.publicationStatus,
      receiptKind: this.context.receiptKind,
      receipt: this.receipt,
      context: this.context,
    });
  }
}

function classifyReceipt(receipt: ObstructionReceipt): ObstructionClassification {
  const write = classifyWriteReceipt(receipt);
  if (write !== null) {
    return write;
  }
  const observation = classifyObservationReceipt(receipt);
  if (observation !== null) {
    return observation;
  }
  throw new WarpError(
    'WarpObstructionError requires a non-retained write receipt or an incomplete OpticReceipt',
    'E_OBSTRUCTION_RECEIPT_INVALID',
  );
}

function classifyWriteReceipt(receipt: ObstructionReceipt): ObstructionClassification | null {
  if (receipt instanceof UnretainedWriteReceipt) {
    return classifyUnretainedWrite(receipt);
  }
  if (receipt instanceof UnpublishedWriteReceipt) {
    return classifyUnpublishedWrite(receipt);
  }
  if (receipt instanceof IndeterminateWriteReceipt) {
    return classifyIndeterminateWrite(receipt);
  }
  return null;
}

function classifyUnretainedWrite(receipt: UnretainedWriteReceipt): ObstructionClassification {
  return Object.freeze({
    code: 'E_WRITE_UNRETAINED',
    message: `Write to graph "${receipt.graph}" by writer "${receipt.writer}" published but was not retained: ${receipt.retention}`,
    publicationStatus: receipt.publicationStatus,
    context: Object.freeze({
      operation: 'write',
      receiptKind: 'UnretainedWriteReceipt',
      publicationStatus: receipt.publicationStatus,
      reason: receipt.retention,
    }),
  });
}

function classifyUnpublishedWrite(receipt: UnpublishedWriteReceipt): ObstructionClassification {
  return Object.freeze({
    code: 'E_WRITE_UNPUBLISHED',
    message: `Write to graph "${receipt.graph}" by writer "${receipt.writer}" did not publish: ${receipt.cause}`,
    publicationStatus: receipt.publicationStatus,
    context: Object.freeze({
      operation: 'write',
      receiptKind: 'UnpublishedWriteReceipt',
      publicationStatus: receipt.publicationStatus,
      reason: receipt.cause,
    }),
  });
}

function classifyIndeterminateWrite(receipt: IndeterminateWriteReceipt): ObstructionClassification {
  const verified = receipt.publication !== null;
  const code: WarpObstructionCode = verified
    ? 'E_WRITE_INDETERMINATE_PUBLISHED'
    : 'E_WRITE_PUBLICATION_UNKNOWN';
  const message = verified
    ? `Write attempt "${receipt.attempt}" on graph "${receipt.graph}" by writer "${receipt.writer}" published, but settlement is indeterminate: ${receipt.requirement}`
    : `Write attempt "${receipt.attempt}" on graph "${receipt.graph}" by writer "${receipt.writer}" has unknown publication status: ${receipt.requirement}`; // nosemgrep: ts-no-unknown-outside-adapters -- semantic value
  return Object.freeze({
    code,
    message,
    publicationStatus: receipt.publicationStatus,
    context: Object.freeze({
      operation: 'write',
      receiptKind: 'IndeterminateWriteReceipt',
      publicationStatus: receipt.publicationStatus,
      reason: receipt.requirement,
    }),
  });
}

function classifyObservationReceipt(receipt: ObstructionReceipt): ObstructionClassification | null {
  if (receipt instanceof CancelledObservationReceipt) {
    return observationClassification(receipt, 'E_READ_CANCELLED', 'CancelledObservationReceipt');
  }
  if (receipt instanceof RefusedObservationReceipt) {
    return observationClassification(receipt, 'E_READ_REFUSED', 'RefusedObservationReceipt');
  }
  return classifyTerminalObservationFailure(receipt);
}

function classifyTerminalObservationFailure(
  receipt: ObstructionReceipt,
): ObstructionClassification | null {
  if (receipt instanceof FailedObservationReceipt) {
    return observationClassification(receipt, 'E_READ_FAILED', 'FailedObservationReceipt');
  }
  if (receipt instanceof BudgetExhaustedObservationReceipt) {
    return observationClassification(
      receipt,
      'E_READ_BUDGET_EXHAUSTED',
      'BudgetExhaustedObservationReceipt',
    );
  }
  return null;
}

function observationClassification(
  receipt: ObstructedObservationReceipt,
  code: WarpObstructionCode,
  receiptKind: string,
): ObstructionClassification {
  const reason = String(receipt.cause);
  return Object.freeze({
    code,
    message: `Observation on graph "${receipt.graph}" (${receipt.question}) ended as ${receipt.status}: ${reason}`,
    publicationStatus: null,
    context: Object.freeze({
      operation: 'observation',
      receiptKind,
      publicationStatus: null,
      reason,
    }),
  });
}
