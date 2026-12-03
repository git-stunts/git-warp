import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import type AttachmentKey from '../AttachmentKey.ts';
import EdgeRecord from '../EdgeRecord.ts';
import NodeId from '../NodeId.ts';
import NodeRecord from '../NodeRecord.ts';
import OwnershipChangeAdmitted from './OwnershipChangeAdmitted.ts';
import OwnershipChangeRefusal, { OWNERSHIP_CHANGE_REFUSALS, type OwnershipChangeRefusalReason } from './OwnershipChangeRefusal.ts';
import type { ReferenceOwner } from './OwnershipFact.ts';
import OwnershipFactSet from './OwnershipFactSet.ts';

/** What local admission says about one change. */
export type OwnershipChangeDecision = OwnershipChangeAdmitted | OwnershipChangeRefusal;

/** Every node and edge that one local change removes, including cascaded and bulk removals. */
export type StructuralRemoval = {
  readonly nodes: readonly NodeId[];
  readonly edges: readonly EdgeRecord[];
};

/**
 * Local admission against the ownership facts that a writer observed
 * (#819, #1200 ruling amendment 5 and M3). It refuses a change that would
 * invalidate an observed position that bears ownership: removing an owner
 * node or edge, removing an endpoint of an owned edge, or clearing or
 * replacing a slot that holds a fact. A removal is judged as a whole, so a
 * cascade or a bulk removal is refused when any element it removes is
 * protected. The first protecting fact in attachment order is reported.
 *
 * This guards the observed basis only. A concurrent writer that did not
 * observe a fact is reconciled by the CRDT join (owner reassertion), not here.
 */
export default class OwnershipRemovalGuard {
  readonly #observed: OwnershipFactSet;

  constructor(observed: OwnershipFactSet) {
    if (!(observed instanceof OwnershipFactSet)) {
      throw new GraphReferenceError('The removal guard needs the observed ownership facts', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.#observed = observed;
    Object.freeze(this);
  }

  /** Judges a removal of `removal.nodes` and `removal.edges`. */
  removal(removal: StructuralRemoval): OwnershipChangeDecision {
    const nodes = new Set(requireNodes(removal.nodes).map((node) => node.toString()));
    const edges = requireEdges(removal.edges);
    for (const fact of this.#observed.facts()) {
      const reason = invalidation(fact.owner, { nodes, edges });
      if (reason !== null) {
        return new OwnershipChangeRefusal(reason, fact);
      }
    }
    return OwnershipChangeAdmitted.INSTANCE;
  }

  /** Judges a clear or replace of one slot of `owner`. */
  slotChange(owner: ReferenceOwner, slot: AttachmentKey): OwnershipChangeDecision {
    const [protecting] = this.#observed.inSlot(owner, slot);
    return protecting === undefined
      ? OwnershipChangeAdmitted.INSTANCE
      : new OwnershipChangeRefusal(OWNERSHIP_CHANGE_REFUSALS.OWNED_SLOT_CHANGE, protecting);
  }
}

/** Why removing `removed` invalidates an ownership fact on `owner`, or null. */
function invalidation(
  owner: ReferenceOwner,
  removed: { readonly nodes: ReadonlySet<string>; readonly edges: readonly EdgeRecord[] },
): OwnershipChangeRefusalReason | null {
  if (owner instanceof NodeRecord) {
    return removed.nodes.has(owner.id.toString()) ? OWNERSHIP_CHANGE_REFUSALS.OWNER_REMOVAL : null;
  }
  if (removed.edges.some((edge) => edge.equals(owner))) {
    return OWNERSHIP_CHANGE_REFUSALS.OWNER_REMOVAL;
  }
  return removesEndpoint(owner, removed.nodes) ? OWNERSHIP_CHANGE_REFUSALS.ENDPOINT_REMOVAL : null;
}

function removesEndpoint(edge: EdgeRecord, nodes: ReadonlySet<string>): boolean {
  return nodes.has(edge.from.toString()) || nodes.has(edge.to.toString());
}

function requireNodes(nodes: readonly NodeId[]): readonly NodeId[] {
  if (!Array.isArray(nodes) || !nodes.every((node) => node instanceof NodeId)) {
    throw new GraphReferenceError('A structural removal names node ids', 'E_GRAPH_REFERENCE_INVALID');
  }
  return nodes;
}

function requireEdges(edges: readonly EdgeRecord[]): readonly EdgeRecord[] {
  if (!Array.isArray(edges) || !edges.every((edge) => edge instanceof EdgeRecord)) {
    throw new GraphReferenceError('A structural removal names edge records', 'E_GRAPH_REFERENCE_INVALID');
  }
  return edges;
}
