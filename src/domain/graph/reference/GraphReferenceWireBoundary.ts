import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import ManifestCommitment from '../../retained/ManifestCommitment.ts';
import EdgeRecord from '../EdgeRecord.ts';
import NodeRecord from '../NodeRecord.ts';
import type { ReferenceOwner } from './OwnershipFact.ts';
import GraphCapabilitySet from './GraphCapabilitySet.ts';
import GraphCapabilityToken from './GraphCapabilityToken.ts';
import GraphIdentity from './GraphIdentity.ts';
import type { default as GraphReference, GraphReferenceParts } from './GraphReference.ts';
import GraphReferenceHandle from './GraphReferenceHandle.ts';
import LiveGraphReference from './LiveGraphReference.ts';
import OwnedGraphReference from './OwnedGraphReference.ts';
import RemoteRepositoryAuthority from './RemoteRepositoryAuthority.ts';
import SameRepositoryAuthority from './SameRepositoryAuthority.ts';

/** The wire tag of an owned reference. */
export const OWNED_REFERENCE_KIND = 'owned';
/** The wire tag of a live reference. */
export const LIVE_REFERENCE_KIND = 'live';

/** The fields that both reference kinds carry on the wire. */
type CommonReferenceWire = {
  readonly graph: string;
  readonly handle: { readonly kind: string; readonly schema: number };
  readonly capabilities: readonly string[];
};

/** An owned reference on the wire: pinned to a manifest commitment in the same repository. */
export type OwnedReferenceWire = CommonReferenceWire & { readonly kind: typeof OWNED_REFERENCE_KIND; readonly pin: string };

/** A live reference on the wire; `repository` is null for the parent's own repository. */
export type LiveReferenceWire = CommonReferenceWire & { readonly kind: typeof LIVE_REFERENCE_KIND; readonly repository: string | null };

/** The typed wire fields of one graph reference, shared by the reference codec, patch operations and checkpoints. */
export type GraphReferenceWire = OwnedReferenceWire | LiveReferenceWire;

/**
 * The boundary between graph reference values and their typed wire fields
 * (#819). Callers that read untyped bytes check the field types first; this
 * module builds the domain reference, whose constructors refuse invalid
 * parts with `GraphReferenceError`.
 */
export default class GraphReferenceWireBoundary {
  /** The wire fields of `reference`. */
  static wireOf(reference: GraphReference): GraphReferenceWire {
    if (reference instanceof OwnedGraphReference) {
      return Object.freeze({ ...commonWireOf(reference), kind: OWNED_REFERENCE_KIND, pin: reference.commitment.toString() });
    }
    if (reference instanceof LiveGraphReference) {
      const { authority } = reference;
      const repository = authority instanceof RemoteRepositoryAuthority ? authority.locator : null;
      return Object.freeze({ ...commonWireOf(reference), kind: LIVE_REFERENCE_KIND, repository });
    }
    throw new GraphReferenceError('Only owned and live graph references have an encoding', 'E_GRAPH_REFERENCE_INVALID');
  }

  /** The domain reference of `wire`. */
  static referenceOf(wire: GraphReferenceWire): GraphReference {
    const parts: GraphReferenceParts = {
      graph: new GraphIdentity(wire.graph),
      handle: new GraphReferenceHandle(wire.handle.kind, wire.handle.schema),
      capabilities: new GraphCapabilitySet(wire.capabilities.map((token) => new GraphCapabilityToken(token))),
    };
    if (wire.kind === OWNED_REFERENCE_KIND) {
      return new OwnedGraphReference({ ...parts, commitment: commitmentOf(wire.pin) });
    }
    const authority = wire.repository === null ? SameRepositoryAuthority.INSTANCE : new RemoteRepositoryAuthority(wire.repository);
    return new LiveGraphReference({ ...parts, authority });
  }

  /** The wire fields of an owner: `[node]`, or `[from, to, label]` for an edge. */
  static ownerWireOf(owner: ReferenceOwner): readonly string[] {
    if (owner instanceof NodeRecord) {
      return Object.freeze([owner.id.toString()]);
    }
    return Object.freeze([owner.from.toString(), owner.to.toString(), owner.typeId.toString()]);
  }

  /** The owner of `wire`; null when it has neither one nor three fields. */
  static ownerOf(wire: readonly string[]): ReferenceOwner | null {
    if (wire.length === 1) {
      return NodeRecord.fromLegacyNodeId(String(wire[0]));
    }
    if (wire.length === 3) {
      return EdgeRecord.fromLegacyEdge({ from: String(wire[0]), to: String(wire[1]), label: String(wire[2]) });
    }
    return null;
  }
}

function commonWireOf(reference: GraphReference): CommonReferenceWire {
  return {
    graph: reference.graph.toString(),
    handle: Object.freeze({ kind: reference.handle.kind, schema: reference.handle.schema }),
    capabilities: Object.freeze([...reference.capabilities.tokens()]),
  };
}

/** The pinned commitment; its own refusal is restated as a graph reference refusal. */
function commitmentOf(pin: string): ManifestCommitment {
  try {
    return new ManifestCommitment(pin);
  } catch {
    throw new GraphReferenceError('An owned graph reference pin must be a manifest commitment', 'E_GRAPH_REFERENCE_INVALID', { context: { pin } });
  }
}
