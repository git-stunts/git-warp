import OpticReceipt, { type IncompleteOpticReceiptFields } from './OpticReceipt.ts';

/** A read that stopped at the limit of its `ReadBudget`. It does not claim an answer. */
export default class BudgetExhaustedObservationReceipt extends OpticReceipt {
  readonly status: 'budget-exhausted' = 'budget-exhausted';

  constructor(fields: IncompleteOpticReceiptFields) {
    super(fields, OpticReceipt.requireCause(fields.cause));
    Object.freeze(this);
  }
}
