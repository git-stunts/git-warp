import GraphReferenceError from '../errors/GraphReferenceError.ts';
import OwnedReferenceClosure from '../graph/reference/OwnedReferenceClosure.ts';

/**
 * A saved basis carries the mark that it holds owned graph reference facts,
 * while owned-reference admission is closed (#1310, #1200 ruling M6). The
 * refusal reads only the mark, not the facts, so it names the basis and no
 * fact. The basis is not used; it is left where it was found. The cone
 * reports it as a `ConeOwnedReferenceObstruction`, and the legacy
 * checkpoint-tail loader throws `toError()`; both carry the code
 * `E_GRAPH_REFERENCE_ADMISSION_CLOSED`.
 */
export default class OwnedReferenceMarkObstruction {
  /** The saved basis that carries the mark, such as `cone basis refs/warp/<lane>/cone/head`. */
  readonly basis: string;

  readonly closure: OwnedReferenceClosure;

  constructor(fields: { readonly basis: string; readonly closure?: OwnedReferenceClosure }) {
    if (typeof fields.basis !== 'string' || fields.basis.length === 0) {
      throw new GraphReferenceError('An owned-reference mark obstruction needs the basis it refuses', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.basis = fields.basis;
    this.closure = fields.closure ?? OwnedReferenceClosure.NOT_RETAINED;
    Object.freeze(this);
  }

  describe(): string {
    return `Saved ${this.basis} holds owned graph reference facts; `
      + `owned graph reference admission is closed ${this.closure.because}`;
  }

  /** The typed error a throwing API reports for this obstruction. */
  toError(): GraphReferenceError {
    return new GraphReferenceError(this.describe(), 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', {
      context: { basis: this.basis },
    });
  }
}
