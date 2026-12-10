import CompletedObservationReceipt from '../../src/domain/api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../src/domain/api/ContinuedCoverage.ts';
import type OpticReceipt from '../../src/domain/api/OpticReceipt.ts';
import type PageContinuation from '../../src/domain/api/PageContinuation.ts';

export default function continuedInventoryPage(receipt: OpticReceipt): PageContinuation {
  if (!(receipt instanceof CompletedObservationReceipt) || !(receipt.coverage instanceof ContinuedCoverage)) {
    throw new TypeError('Expected a continued inventory page');
  }
  return receipt.coverage.continuation;
}
