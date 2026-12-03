import BudgetExhaustedObservationReceipt from '../../api/BudgetExhaustedObservationReceipt.ts';
import CancelledObservationReceipt from '../../api/CancelledObservationReceipt.ts';
import CompletedObservationReceipt from '../../api/CompletedObservationReceipt.ts';
import FailedObservationReceipt from '../../api/FailedObservationReceipt.ts';
import type { RepairHint } from '../../api/ReceiptSupport.ts';
import RefusedObservationReceipt from '../../api/RefusedObservationReceipt.ts';
import type WarpReadRequest from '../../api/WarpReadRequest.ts';

const BUDGET_EXHAUSTED = 'budget-exhausted';
const CANCELLED = 'cancelled';

/** Makes the terminal receipts of one read (decision D3): each names the read's request. */
export default class ObservationReceipts {
  readonly #read: { readonly graph: string; readonly observer: string; readonly purpose: string; readonly question: string };

  constructor(request: WarpReadRequest) {
    this.#read = Object.freeze({
      graph: request.graph,
      observer: request.observer.toString(),
      purpose: request.purpose.toString(),
      question: request.question,
    });
    Object.freeze(this);
  }

  completed(records: number): CompletedObservationReceipt {
    return new CompletedObservationReceipt({ ...this.#read, records });
  }

  cancelled(records: number): CancelledObservationReceipt {
    return new CancelledObservationReceipt({ ...this.#read, records, cause: CANCELLED });
  }

  refused(cause: string): RefusedObservationReceipt {
    return new RefusedObservationReceipt({ ...this.#read, records: 0, cause });
  }

  failed(cause: string, detail: { readonly records?: number; readonly repairHints?: readonly RepairHint[] } = {}): FailedObservationReceipt {
    return new FailedObservationReceipt({
      ...this.#read, records: detail.records ?? 0, cause,
      ...(detail.repairHints === undefined ? {} : { repairHints: detail.repairHints }),
    });
  }

  exhausted(records: number): BudgetExhaustedObservationReceipt {
    return new BudgetExhaustedObservationReceipt({ ...this.#read, records, cause: BUDGET_EXHAUSTED });
  }
}
