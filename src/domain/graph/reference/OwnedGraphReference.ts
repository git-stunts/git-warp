import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import ManifestCommitment from '../../retained/ManifestCommitment.ts';
import GraphReference, { type GraphReferenceParts } from './GraphReference.ts';
import GraphReferenceRetention from './GraphReferenceRetention.ts';
import SameRepositoryAuthority from './SameRepositoryAuthority.ts';

/** The descriptor parts of an owned reference. */
export type OwnedGraphReferenceParts = GraphReferenceParts & {
  readonly commitment: ManifestCommitment;
};

/**
 * Finite structural ownership of a child graph (#819, #903): the child is in
 * the same repository and is pinned to one retained manifest commitment
 * (#815). The commitment is the child's root, so the reference takes part in
 * the parent's commitments without opening child state.
 */
export default class OwnedGraphReference extends GraphReference {
  readonly commitment: ManifestCommitment;

  constructor(parts: OwnedGraphReferenceParts) {
    super(parts);
    this.commitment = requireCommitment(parts.commitment);
    Object.freeze(this);
  }

  override get authority(): SameRepositoryAuthority {
    return SameRepositoryAuthority.INSTANCE;
  }

  override get retention(): GraphReferenceRetention {
    return GraphReferenceRetention.RETAINED_BY_OWNER;
  }

  override equals(other: GraphReference): boolean {
    return other instanceof OwnedGraphReference && this.sharesParts(other) && other.commitment.equals(this.commitment);
  }
}

function requireCommitment(commitment: ManifestCommitment): ManifestCommitment {
  if (!(commitment instanceof ManifestCommitment)) {
    throw new GraphReferenceError('An owned graph reference must be pinned to a manifest commitment', 'E_GRAPH_REFERENCE_INVALID');
  }
  return commitment;
}
