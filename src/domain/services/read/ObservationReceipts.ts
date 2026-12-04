import BudgetExhaustedObservationReceipt from '../../api/BudgetExhaustedObservationReceipt.ts';
import CancelledObservationReceipt from '../../api/CancelledObservationReceipt.ts';
import type CompleteCoverage from '../../api/CompleteCoverage.ts';
import CompletedObservationReceipt from '../../api/CompletedObservationReceipt.ts';
import type ContinuedCoverage from '../../api/ContinuedCoverage.ts';
import FailedObservationReceipt from '../../api/FailedObservationReceipt.ts';
import type ReadAccounting from '../../api/ReadAccounting.ts';
import type { RepairHint } from '../../api/ReceiptSupport.ts';
import RefusedObservationReceipt from '../../api/RefusedObservationReceipt.ts';
import type WarpReadRequest from '../../api/WarpReadRequest.ts';

const BUDGET_EXHAUSTED = 'budget-exhausted';
const CANCELLED = 'cancelled';

/** A paged read's total so far, when the read is a page; omitted for a single read. */
type Aggregate = { readonly aggregate?: ReadAccounting };
/** The bytes a read emitted, which are the bytes charged to its grant; zero when omitted. */
type Emitted = Aggregate & { readonly bytes?: number };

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

  completed(records: number, detail: Emitted & { readonly coverage?: CompleteCoverage | ContinuedCoverage } = {}): CompletedObservationReceipt {
    return new CompletedObservationReceipt({ ...this.#read, records, ...detail });
  }

  cancelled(records: number, detail: Emitted = {}): CancelledObservationReceipt {
    return new CancelledObservationReceipt({ ...this.#read, ...detail, records, cause: CANCELLED });
  }

  /** A refusal reads nothing; a refused resume carries what its session spent before it. */
  refused(cause: string, spent: ReadAccounting | null = null): RefusedObservationReceipt {
    return new RefusedObservationReceipt({ ...this.#read, records: 0, cause, ...(spent === null ? {} : { aggregate: spent }) });
  }

  failed(cause: string, detail: Aggregate & { readonly records?: number; readonly repairHints?: readonly RepairHint[] } = {}): FailedObservationReceipt {
    return new FailedObservationReceipt({ ...this.#read, ...detail, records: detail.records ?? 0, cause });
  }

  exhausted(records: number, aggregate?: ReadAccounting): BudgetExhaustedObservationReceipt {
    return new BudgetExhaustedObservationReceipt({ ...this.#read, records, cause: BUDGET_EXHAUSTED, ...(aggregate === undefined ? {} : { aggregate }) });
  }
}
