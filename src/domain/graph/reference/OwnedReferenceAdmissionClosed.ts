import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import OwnedGraphReference from './OwnedGraphReference.ts';
import OwnedReferenceClosure from './OwnedReferenceClosure.ts';

/**
 * Owned-reference admission is closed until #821 lands (#1200 ruling
 * amendment 9), or the caller gave no policy (#1313). The attach is refused
 * and nothing is written.
 */
export default class OwnedReferenceAdmissionClosed {
  readonly reference: OwnedGraphReference;
  readonly closure: OwnedReferenceClosure;

  constructor(reference: OwnedGraphReference, closure: OwnedReferenceClosure = OwnedReferenceClosure.NOT_RETAINED) {
    if (!(reference instanceof OwnedGraphReference)) {
      throw new GraphReferenceError('The activation gate refuses owned graph references only', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.reference = reference;
    this.closure = closure;
    Object.freeze(this);
  }
}
