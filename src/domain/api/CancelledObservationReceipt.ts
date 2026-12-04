import OpticReceipt, { type IncompleteOpticReceiptFields } from './OpticReceipt.ts';

/** A read that cancellation stopped before another terminal result won. */
export default class CancelledObservationReceipt extends OpticReceipt {
  readonly status: 'cancelled' = 'cancelled';

  constructor(fields: IncompleteOpticReceiptFields) {
    super(fields, OpticReceipt.requireCause(fields.cause));
    Object.freeze(this);
  }
}
