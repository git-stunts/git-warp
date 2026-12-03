import OpticError from '../errors/OpticError.ts';
import CompleteCoverage from './CompleteCoverage.ts';
import ContinuedCoverage from './ContinuedCoverage.ts';
import OpticReceipt, { type OpticReceiptFields } from './OpticReceipt.ts';

/**
 * A read that answered its question. It is the only receipt that claims an answer. Its
 * `coverage` says whether the answer is complete or whether a further page exists.
 */
export default class CompletedObservationReceipt extends OpticReceipt {
  readonly status: 'completed' = 'completed';
  readonly coverage: CompleteCoverage | ContinuedCoverage;

  constructor(fields: OpticReceiptFields & { readonly coverage?: CompleteCoverage | ContinuedCoverage }) {
    super(fields, null);
    const coverage = fields.coverage ?? CompleteCoverage.INSTANCE;
    if (!(coverage instanceof CompleteCoverage) && !(coverage instanceof ContinuedCoverage)) {
      throw new OpticError('A completed receipt needs CompleteCoverage or ContinuedCoverage');
    }
    this.coverage = coverage;
    Object.freeze(this);
  }
}
