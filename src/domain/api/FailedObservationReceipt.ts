import OpticReceipt, { type IncompleteOpticReceiptFields } from './OpticReceipt.ts';
import { freezeRepairHints, type RepairHint } from './ReceiptSupport.ts';

/** A read that failed, such as one whose store was unavailable or whose cone obstructed. */
export default class FailedObservationReceipt extends OpticReceipt {
  readonly status: 'failed' = 'failed';
  /** What an operator can do about the failure. Empty when nothing applies. */
  readonly repairHints: readonly RepairHint[];

  constructor(fields: IncompleteOpticReceiptFields & { readonly repairHints?: readonly RepairHint[] }) {
    super(fields, OpticReceipt.requireCause(fields.cause));
    this.repairHints = freezeRepairHints(fields.repairHints ?? []);
    Object.freeze(this);
  }
}
