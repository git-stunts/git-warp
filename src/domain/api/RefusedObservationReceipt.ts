import OpticReceipt, { type IncompleteOpticReceiptFields } from './OpticReceipt.ts';

/** A read that was refused before it read anything, such as one the access boundary denied. */
export default class RefusedObservationReceipt extends OpticReceipt {
  readonly status: 'refused' = 'refused';

  constructor(fields: IncompleteOpticReceiptFields) {
    super(fields, OpticReceipt.requireCause(fields.cause));
    Object.freeze(this);
  }
}
