import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import ManifestCommitment from '../../retained/ManifestCommitment.ts';
import GraphReference, { type GraphReferenceParts } from './GraphReference.ts';
import GraphReferenceRetention from './GraphReferenceRetention.ts';
import GraphCapabilitySet from './GraphCapabilitySet.ts';
import GraphIdentity from './GraphIdentity.ts';
import GraphReferenceHandle from './GraphReferenceHandle.ts';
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

  /**
   * An owned reference to `graph`, pinned to the manifest commitment `commitment`
   * (64 lowercase hex characters), for the current retained-manifest handle.
   */
  static of(fields: { readonly graph: string; readonly commitment: string; readonly capabilities?: readonly string[] }): OwnedGraphReference {
    return new OwnedGraphReference({
      graph: new GraphIdentity(fields.graph),
      handle: GraphReferenceHandle.retainedManifest(),
      capabilities: GraphCapabilitySet.of(fields.capabilities ?? []),
      commitment: new ManifestCommitment(fields.commitment),
    });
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
