import GraphReferenceError from '../errors/GraphReferenceError.ts';
import OwnedReferenceClosure from '../graph/reference/OwnedReferenceClosure.ts';
import OwnershipFact from '../graph/reference/OwnershipFact.ts';

/**
 * A stored state (a checkpoint, or cone records) holds an owned graph
 * reference fact while owned-reference admission is closed (#1200 ruling M6,
 * #819 F-8). The state is not used as a basis; it is left where it was found.
 */
export default class OwnedReferenceStateObstruction {
  /** The first owned fact the state holds, in fact order. */
  readonly fact: OwnershipFact;
  readonly factCount: number;

  readonly closure: OwnedReferenceClosure;

  constructor(fields: { readonly fact: OwnershipFact; readonly factCount: number; readonly closure?: OwnedReferenceClosure }) {
    if (!(fields.fact instanceof OwnershipFact) || !Number.isSafeInteger(fields.factCount) || fields.factCount < 1) {
      throw new GraphReferenceError('An owned-reference state obstruction needs an owned fact and a positive fact count', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.fact = fields.fact;
    this.factCount = fields.factCount;
    this.closure = fields.closure ?? OwnedReferenceClosure.NOT_RETAINED;
    Object.freeze(this);
  }

  describe(): string {
    return `Stored state holds ${String(this.factCount)} owned graph reference fact(s), first ${this.fact.attachment.toString()}; `
      + `owned graph reference admission is closed ${this.closure.because}`;
  }

  /** The typed error a throwing API reports for this obstruction. */
  toError(): GraphReferenceError {
    return new GraphReferenceError(this.describe(), 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', {
      context: {
        attachment: this.fact.attachment.toString(),
        graph: this.fact.reference.graph.toString(),
        factCount: this.factCount,
      },
    });
  }
}
