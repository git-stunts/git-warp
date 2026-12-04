import type { Dot } from '../crdt/Dot.ts';
import GraphReferenceError from '../errors/GraphReferenceError.ts';
import ReferenceOwnershipError from '../errors/ReferenceOwnershipError.ts';
import AttachmentKey from '../graph/AttachmentKey.ts';
import EdgeRecord from '../graph/EdgeRecord.ts';
import NodeId from '../graph/NodeId.ts';
import NodeRecord from '../graph/NodeRecord.ts';
import GraphIdentity from '../graph/reference/GraphIdentity.ts';
import GraphReference from '../graph/reference/GraphReference.ts';
import OwnedGraphReference from '../graph/reference/OwnedGraphReference.ts';
import OwnedReferenceActivation from '../graph/reference/OwnedReferenceActivation.ts';
import OwnedReferenceAdmissionClosed from '../graph/reference/OwnedReferenceAdmissionClosed.ts';
import OwnerReassertion from '../graph/reference/OwnerReassertion.ts';
import OwnershipChangeRefusal from '../graph/reference/OwnershipChangeRefusal.ts';
import type { ReferenceOwner } from '../graph/reference/OwnershipFact.ts';
import OwnershipFactSet from '../graph/reference/OwnershipFactSet.ts';
import OwnershipRemovalGuard, { type OwnershipChangeDecision } from '../graph/reference/OwnershipRemovalGuard.ts';
import ReferenceAttach from '../types/ops/ReferenceAttach.ts';
import { compareStrings } from '../utils/StringComparison.ts';
import { decodeEdgeKey, encodeEdgeKey } from './KeyCodec.ts';
import type BoundedNodeRemovalBasis from './BoundedNodeRemovalBasis.ts';
import type ConeWriteBasis from './cone/ConeWriteBasis.ts';
import type WarpState from './state/WarpState.ts';
import type { OwnershipRemovalIntent } from './PatchBuilderRemovalRuntime.ts';

/** A bounded or cone write basis. */
type WriteBasis = BoundedNodeRemovalBasis | ConeWriteBasis;

/** What the reference runtime reads from its patch builder. */
export type PatchBuilderReferenceContext = {
  readonly graphName: string;
  readonly activation: OwnedReferenceActivation;
  /** The materialized state the write observes, or null. */
  readonly getSnapshotState: () => WarpState | null;
  /** The bounded or cone write basis, or null; its ownership facts join the observed facts. */
  readonly getWriteBasis: () => WriteBasis | null;
  /** True when this write added the node or edge with this membership key. */
  readonly addedInWrite: (element: string) => boolean;
  /** True when this write removed the node or edge with this membership key. */
  readonly removedInWrite: (element: string) => boolean;
  /** The encoded add dots this write issued for the element with this membership key. */
  readonly inWriteDots: (element: string) => readonly string[];
  /** Issues one fresh dot of this writer and includes it in the patch context. */
  readonly mint: () => Dot;
};

/**
 * The graph reference part of a patch builder (#819, #1200 ruling).
 *
 * It lowers `attachReference` into a {@link ReferenceAttach}, after the local
 * admission checks: a valid reference, the activation gate, an owner that the
 * write observes and has not removed earlier, no change to a slot that holds an ownership fact, and no
 * self-ownership. It also judges every removal of the write against the
 * ownership facts that the write observes, including the facts that the
 * write itself attaches. A refused call records nothing.
 */
export default class PatchBuilderReferenceRuntime {
  readonly #context: PatchBuilderReferenceContext;
  #inWrite: OwnershipFactSet = OwnershipFactSet.unbound();

  constructor(context: PatchBuilderReferenceContext) {
    if (!(context.activation instanceof OwnedReferenceActivation)) {
      throw new GraphReferenceError('A patch builder needs an owned-reference activation gate', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.#context = context;
  }

  /** The attach operation for `reference` in `slot` of `owner`. */
  attach(owner: ReferenceOwner, slot: string, reference: GraphReference): ReferenceAttach {
    const admitted = this.#admit(reference);
    const key = new AttachmentKey(slot);
    const graph = new GraphIdentity(this.#context.graphName);
    const closure = this.#observedClosure(owner);
    this.#guardSlot(owner, key);
    const dots = this.#reassertionDots(admitted, graph, closure.elements);
    const op = new ReferenceAttach({ graph, owner, slot: key, reference: admitted, observed: closure.observed, dots });
    if (op.fact !== null) {
      this.#inWrite = this.#inWrite.with(op.fact);
    }
    return op;
  }

  /** Refuses a slot change that would invalidate an ownership fact the write observes. */
  #guardSlot(owner: ReferenceOwner, key: AttachmentKey): void {
    const guard = this.#guard();
    if (guard !== null) {
      this.#refuse(guard.slotChange(owner, key));
    }
  }

  /** One fresh dot per closure element for an owned attach, none for a live one; refuses self-ownership before it mints. */
  #reassertionDots(admitted: GraphReference, graph: GraphIdentity, elements: readonly string[]): Dot[] {
    if (!(admitted instanceof OwnedGraphReference)) {
      return [];
    }
    if (admitted.graph.equals(graph)) {
      throw new GraphReferenceError('A graph cannot own itself', 'E_GRAPH_REFERENCE_SELF_OWNED', { context: { graph: graph.toString() } });
    }
    return elements.map(() => this.#context.mint());
  }

  /** The membership key of the element this attach writes. */
  static elementOf(owner: ReferenceOwner): string {
    return owner instanceof NodeRecord ? owner.id.toString() : edgeKeyOf(owner);
  }

  /** Throws `ReferenceOwnershipError` when one removal call would invalidate an observed ownership fact. */
  guardRemoval(removal: OwnershipRemovalIntent): void {
    const guard = this.#guard();
    if (guard === null) {
      return;
    }
    const nodes = removal.nodes.map((node) => new NodeId(node));
    const edges = removal.edges.map((edge) => EdgeRecord.fromLegacyEdge(edge));
    this.#refuse(guard.removal({ nodes, edges }));
  }

  #admit(reference: GraphReference): GraphReference {
    if (!(reference instanceof GraphReference)) {
      throw new GraphReferenceError('attachReference needs an owned or live graph reference', 'E_GRAPH_REFERENCE_INVALID');
    }
    const admitted = this.#context.activation.admit(reference);
    if (admitted instanceof OwnedReferenceAdmissionClosed) {
      throw new GraphReferenceError('Owned graph reference admission is closed until referenced manifests are retained (#821)', 'E_GRAPH_REFERENCE_ADMISSION_CLOSED');
    }
    return admitted;
  }

  /** The owner closure's membership keys and the dots the write observes for them; refuses an owner the write does not observe. */
  #observedClosure(owner: ReferenceOwner): { readonly elements: readonly string[]; readonly observed: readonly string[] } {
    const closure = OwnerReassertion.of(owner);
    const elements = [...closure.nodes.map((node) => node.toString()), ...(closure.edge === null ? [] : [edgeKeyOf(closure.edge)])];
    const state = this.#context.getSnapshotState();
    const basis = this.#context.getWriteBasis();
    this.#requireObserved(owner, state, basis);
    this.#requireNotRemovedInWrite(owner, elements);
    const observed = new Set<string>();
    for (const [index, element] of elements.entries()) {
      const isEdge = closure.edge !== null && index === elements.length - 1;
      for (const dot of [...stateDotsOf(state, element, isEdge), ...basisDotsOf(basis, element, isEdge), ...this.#context.inWriteDots(element)]) {
        observed.add(dot);
      }
    }
    return { elements, observed: [...observed].sort(compareStrings) };
  }

  /** Refuses an owner that is visible neither in the observed state nor in the write basis, and not added in this write. */
  #requireObserved(owner: ReferenceOwner, state: WarpState | null, basis: WriteBasis | null): void {
    const seen = isVisible(owner, state) || basisSees(owner, basis);
    if (!seen && !this.#context.addedInWrite(PatchBuilderReferenceRuntime.elementOf(owner))) {
      throw new GraphReferenceError('attachReference needs an owner that the write observes', 'E_GRAPH_REFERENCE_OWNER_UNOBSERVED', {
        context: { owner: owner.id.toString() },
      });
    }
  }

  /** Refuses an owner whose closure (the node, or the edge and its endpoints) this write removed earlier: the write no longer observes it. */
  #requireNotRemovedInWrite(owner: ReferenceOwner, elements: readonly string[]): void {
    if (elements.some((element) => this.#context.removedInWrite(element))) {
      throw new GraphReferenceError('attachReference needs an owner that the write has not removed', 'E_GRAPH_REFERENCE_OWNER_UNOBSERVED', {
        context: { owner: owner.id.toString() },
      });
    }
  }

  /** The guard over the facts the write observes (snapshot, write basis and its own); null when there is none. */
  #guard(): OwnershipRemovalGuard | null {
    const facts = this.#observedFacts().join(this.#inWrite);
    return facts.size === 0 ? null : new OwnershipRemovalGuard(facts);
  }

  /** The facts from the materialized snapshot joined with the facts the write basis loaded. */
  #observedFacts(): OwnershipFactSet {
    const snapshot = this.#context.getSnapshotState()?.references.facts() ?? OwnershipFactSet.unbound();
    return snapshot.join(this.#context.getWriteBasis()?.ownershipFacts() ?? OwnershipFactSet.unbound());
  }

  #refuse(decision: OwnershipChangeDecision): void {
    if (decision instanceof OwnershipChangeRefusal) {
      throw new ReferenceOwnershipError(decision);
    }
  }
}

function isVisible(owner: ReferenceOwner, state: WarpState | null): boolean {
  if (state === null) {
    return false;
  }
  return owner instanceof NodeRecord ? state.hasNodeRecord(owner.id) : state.getEdgeRecord(owner.id)?.equals(owner) === true;
}

/** True when the write basis observes `owner` alive. */
function basisSees(owner: ReferenceOwner, basis: WriteBasis | null): boolean {
  if (basis === null) {
    return false;
  }
  return owner instanceof NodeRecord
    ? basis.containsNode(owner.id.toString())
    : basis.containsEdge(owner.from.toString(), owner.to.toString(), owner.typeId.toString());
}

/** The live add dots that the write basis observes for one closure element. */
function basisDotsOf(basis: WriteBasis | null, element: string, isEdge: boolean): readonly string[] {
  if (basis === null) {
    return [];
  }
  if (!isEdge) {
    return basis.nodeDots(element);
  }
  const { from, to, label } = decodeEdgeKey(element);
  return basis.containsEdge(from, to, label) ? basis.edgeDots(from, to, label) : [];
}

function stateDotsOf(state: WarpState | null, element: string, isEdge: boolean): readonly string[] {
  if (state === null) {
    return [];
  }
  return [...(isEdge ? state.edgeAlive : state.nodeAlive).getDots(element)];
}

function edgeKeyOf(edge: EdgeRecord): string {
  return encodeEdgeKey(edge.from.toString(), edge.to.toString(), edge.typeId.toString());
}
