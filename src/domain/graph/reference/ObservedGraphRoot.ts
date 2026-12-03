import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import ManifestCommitment from '../../retained/ManifestCommitment.ts';
import LiveGraphReference from './LiveGraphReference.ts';

/**
 * The receipt of one live resolution (#819): the manifest commitment that
 * the resolver observed for `reference` in this reading execution.
 */
export default class ObservedGraphRoot {
  readonly reference: LiveGraphReference;
  readonly root: ManifestCommitment;

  constructor(reference: LiveGraphReference, root: ManifestCommitment) {
    if (!(reference instanceof LiveGraphReference) || !(root instanceof ManifestCommitment)) {
      throw new GraphReferenceError('An observed root needs a live graph reference and a manifest commitment', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.reference = reference;
    this.root = root;
    Object.freeze(this);
  }
}
