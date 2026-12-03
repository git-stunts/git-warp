import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import type ManifestCommitment from '../../retained/ManifestCommitment.ts';
import OwnedGraphReference from './OwnedGraphReference.ts';

/** The root of an owned reference: its pinned manifest commitment, taken without reading child state (#819). */
export default class PinnedGraphRoot {
  readonly reference: OwnedGraphReference;

  constructor(reference: OwnedGraphReference) {
    if (!(reference instanceof OwnedGraphReference)) {
      throw new GraphReferenceError('A pinned root belongs to an owned graph reference', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.reference = reference;
    Object.freeze(this);
  }

  get root(): ManifestCommitment {
    return this.reference.commitment;
  }
}
