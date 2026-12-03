import OpticReceipt, { type OpticReceiptFields } from './OpticReceipt.ts';

/** A read that answered its question. It is the only receipt that claims an answer. */
export default class CompletedObservationReceipt extends OpticReceipt {
  readonly status: 'completed' = 'completed';

  constructor(fields: OpticReceiptFields) {
    super(fields, null);
    Object.freeze(this);
  }
}
