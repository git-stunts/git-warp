/**
 * ReferenceAttach — attaches a graph reference to a node or edge slot (#819).
 *
 * An owned attach records a structural ownership fact and reasserts the
 * owner's minimum structural closure with the fresh membership dots it
 * carries (#1200 ruling amendments 1 and 2). A live attach writes the slot's
 * last-writer-wins live value. The reducer work lives in
 * `ReferenceAttachEffect`.
 *
 * The enumerable fields are the persisted wire form; the validated domain
 * values are kept in private fields.
 */

import { Dot, encodeDot } from '../../crdt/Dot.ts';
import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import AttachmentKey from '../../graph/AttachmentKey.ts';
import EdgeRecord from '../../graph/EdgeRecord.ts';
import NodeRecord from '../../graph/NodeRecord.ts';
import GraphIdentity from '../../graph/reference/GraphIdentity.ts';
import GraphReference from '../../graph/reference/GraphReference.ts';
import GraphReferenceWireBoundary, { type GraphReferenceWire } from '../../graph/reference/GraphReferenceWireBoundary.ts';
import LiveGraphReference from '../../graph/reference/LiveGraphReference.ts';
import OwnedGraphReference from '../../graph/reference/OwnedGraphReference.ts';
import OwnedReferenceAttachment from '../../graph/reference/OwnedReferenceAttachment.ts';
import OwnershipFact, { type ReferenceOwner } from '../../graph/reference/OwnershipFact.ts';
import ReferenceAttachmentId from '../../graph/reference/ReferenceAttachmentId.ts';
import ReferenceAttachEffect from '../../services/state/ReferenceAttachEffect.ts';
import type WarpState from '../../services/state/WarpState.ts';
import type { EventId } from '../../utils/EventId.ts';
import type { MutablePatchDiff } from '../PatchDiff.ts';
import Op from './Op.ts';
import type OpOutcomeResult from './OpOutcomeResult.ts';
import { OP_SCOPE_BOTH } from './OpScope.ts';
import type { SnapshotBeforeOp } from './SnapshotBeforeOp.ts';

/** The validated parts of one attach. */
export type ReferenceAttachParts = {
  /** The parent graph that holds the owner. */
  readonly graph: GraphIdentity;
  readonly owner: ReferenceOwner;
  readonly slot: AttachmentKey;
  readonly reference: GraphReference;
  /** Encoded owner closure dots that the writer observed: the owner incarnation the attach binds to. */
  readonly observed: readonly string[];
  /** Fresh reassertion dots, one per closure element (nodes in closure order, then the edge); none for a live attach. */
  readonly dots: readonly Dot[];
};

/** What an attach writes: an owned attachment, or a live slot value. */
export type ReferenceAttachPayload = OwnedReferenceAttachment | LiveGraphReference;

export default class ReferenceAttach extends Op<'ReferenceAttach'> {
  readonly receiptName = 'ReferenceAttach' as const;
  readonly graph: string;
  /** `[node]` for a node owner, `[from, to, label]` for an edge owner. */
  readonly owner: readonly string[];
  readonly slot: string;
  readonly reference: GraphReferenceWire;
  readonly observed: readonly string[];
  readonly dots: readonly Dot[];
  readonly #parts: ReferenceAttachParts;
  readonly #payload: ReferenceAttachPayload;

  constructor(parts: ReferenceAttachParts) {
    super('ReferenceAttach', OP_SCOPE_BOTH);
    requireParts(parts);
    this.#parts = Object.freeze({ ...parts, observed: Object.freeze([...parts.observed]), dots: Object.freeze([...parts.dots]) });
    this.#payload = payloadOf(this.#parts);
    this.graph = parts.graph.toString();
    this.owner = GraphReferenceWireBoundary.ownerWireOf(parts.owner);
    this.slot = parts.slot.toString();
    this.reference = GraphReferenceWireBoundary.wireOf(parts.reference);
    this.observed = this.#parts.observed;
    this.dots = this.#parts.dots;
    Object.freeze(this);
  }

  /** The validated parts. */
  get parts(): ReferenceAttachParts {
    return this.#parts;
  }

  /** What this attach writes. */
  get payload(): ReferenceAttachPayload {
    return this.#payload;
  }

  /** The ownership fact an owned attach records; null for a live attach. */
  get fact(): OwnershipFact | null {
    return this.#payload instanceof OwnedReferenceAttachment ? this.#payload.fact : null;
  }

  validate(): void { /* validated in constructor */ }

  mutate(state: WarpState, eventId: EventId): void {
    ReferenceAttachEffect.mutate(this, state, eventId);
  }

  outcome(state: WarpState, eventId: EventId): OpOutcomeResult {
    return ReferenceAttachEffect.outcome(this, state, eventId);
  }

  snapshot(state: WarpState): SnapshotBeforeOp {
    return ReferenceAttachEffect.snapshot(this, state);
  }

  accumulate(diff: MutablePatchDiff, state: WarpState, before: SnapshotBeforeOp): void {
    ReferenceAttachEffect.accumulate(this, { diff, state, before });
  }
}

function requireParts(parts: ReferenceAttachParts): void {
  const checks = [
    parts.graph instanceof GraphIdentity,
    isLegacyOwner(parts.owner),
    parts.slot instanceof AttachmentKey,
    parts.reference instanceof GraphReference,
    Array.isArray(parts.observed) && parts.observed.every((dot) => typeof dot === 'string' && dot.length > 0),
    Array.isArray(parts.dots) && parts.dots.every((dot) => dot instanceof Dot),
  ];
  if (checks.includes(false)) {
    throw new GraphReferenceError(
      'ReferenceAttach needs a parent graph, a node or edge owner, a slot key, a graph reference, observed dots and reassertion dots',
      'E_GRAPH_REFERENCE_INVALID',
    );
  }
}

/** True for a node or edge record that has the persisted identity of its wire fields. */
function isLegacyOwner(owner: ReferenceOwner): boolean {
  if (owner instanceof NodeRecord) {
    return owner.equals(NodeRecord.fromLegacyNodeId(owner.id.toString()));
  }
  return owner instanceof EdgeRecord
    && owner.equals(EdgeRecord.fromLegacyEdge({ from: owner.from.toString(), to: owner.to.toString(), label: owner.typeId.toString() }));
}

/** The owned attachment, whose identity is its first reassertion dot; or the live value, which carries no dot. */
function payloadOf(parts: ReferenceAttachParts): ReferenceAttachPayload {
  if (parts.reference instanceof OwnedGraphReference) {
    const [first] = parts.dots;
    const fact = new OwnershipFact({
      parent: parts.graph,
      owner: parts.owner,
      slot: parts.slot,
      attachment: new ReferenceAttachmentId(first === undefined ? '' : encodeDot(first)),
      reference: parts.reference,
    });
    return OwnedReferenceAttachment.of(fact, parts.dots);
  }
  if (!(parts.reference instanceof LiveGraphReference) || parts.dots.length > 0) {
    throw new GraphReferenceError('A live attach carries no reassertion dot', 'E_GRAPH_REFERENCE_INVALID', {
      context: { dots: parts.dots.length },
    });
  }
  return parts.reference;
}
