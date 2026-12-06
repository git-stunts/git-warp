import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import OwnedGraphReference from './OwnedGraphReference.ts';

/**
 * Owned-reference admission is closed until #821 lands (#1200 ruling
 * amendment 9). The attach is refused and nothing is written.
 */
export default class OwnedReferenceAdmissionClosed {
  readonly reference: OwnedGraphReference;

  constructor(reference: OwnedGraphReference) {
    if (!(reference instanceof OwnedGraphReference)) {
      throw new GraphReferenceError('The activation gate refuses owned graph references only', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.reference = reference;
    Object.freeze(this);
  }
}
