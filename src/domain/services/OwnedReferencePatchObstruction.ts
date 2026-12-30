import GraphReferenceError from '../errors/GraphReferenceError.ts';
import OwnedGraphReference from '../graph/reference/OwnedGraphReference.ts';
import OwnedReferenceClosure from '../graph/reference/OwnedReferenceClosure.ts';

/**
 * A patch carries an owned `ReferenceAttach` while owned-reference admission
 * is closed (#1200 ruling M6, #819 F-8). The whole patch is refused before
 * any of its ops is applied; the patch itself is left where it was found.
 */
export default class OwnedReferencePatchObstruction {
  readonly patchSha: string;
  readonly writer: string;
  readonly lamport: number;
  /** Index of the first owned attach in the patch. */
  readonly opIndex: number;
  readonly reference: OwnedGraphReference;

  readonly closure: OwnedReferenceClosure;

  constructor(fields: {
    readonly patchSha: string;
    readonly writer: string;
    readonly lamport: number;
    readonly opIndex: number;
    readonly reference: OwnedGraphReference;
    readonly closure?: OwnedReferenceClosure;
  }) {
    if (!(fields.reference instanceof OwnedGraphReference) || !Number.isSafeInteger(fields.opIndex) || fields.opIndex < 0) {
      throw new GraphReferenceError('An owned-reference patch obstruction needs an owned reference and an op index', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.patchSha = fields.patchSha;
    this.writer = fields.writer;
    this.lamport = fields.lamport;
    this.opIndex = fields.opIndex;
    this.reference = fields.reference;
    this.closure = fields.closure ?? OwnedReferenceClosure.NOT_RETAINED;
    Object.freeze(this);
  }

  describe(): string {
    return `Patch ${this.patchSha} op ${String(this.opIndex)} attaches owned graph reference ${this.reference.graph.toString()}; `
      + `owned graph reference admission is closed ${this.closure.because}`;
  }

  /** The typed error a throwing API reports for this obstruction. */
  toError(): GraphReferenceError {
    return new GraphReferenceError(this.describe(), 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', {
      context: {
        patchSha: this.patchSha,
        writer: this.writer,
        lamport: this.lamport,
        opIndex: this.opIndex,
        graph: this.reference.graph.toString(),
      },
    });
  }
}
