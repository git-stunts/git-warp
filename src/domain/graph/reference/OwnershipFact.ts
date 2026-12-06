import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import type ManifestCommitment from '../../retained/ManifestCommitment.ts';
import AttachmentKey from '../AttachmentKey.ts';
import EdgeRecord from '../EdgeRecord.ts';
import NodeRecord from '../NodeRecord.ts';
import GraphIdentity from './GraphIdentity.ts';
import OwnedGraphReference from './OwnedGraphReference.ts';
import ReferenceAttachmentId from './ReferenceAttachmentId.ts';

/**
 * The node or edge position that owns a child graph. An edge owner is the
 * whole edge record, so the fact keeps its exact endpoint bindings.
 */
export type ReferenceOwner = NodeRecord | EdgeRecord;

/** The parts of one structural ownership fact. */
export type OwnershipFactParts = {
  /** The graph that holds the owner position. */
  readonly parent: GraphIdentity;
  readonly owner: ReferenceOwner;
  readonly slot: AttachmentKey;
  readonly attachment: ReferenceAttachmentId;
  readonly reference: OwnedGraphReference;
};

/**
 * One structural ownership fact (#819, #1200 ruling): the relation from an
 * owner position and slot key to a child graph's manifest commitment, with
 * its own attachment identity.
 *
 * A fact is not a property value and not a slot register. The owner's
 * references, a slot's references and the manifests that facts retain are
 * projections of the same set of facts. Facts are monotonic: no removal,
 * clear, replace, reclamation, compaction, snapshot, reopen or sync order
 * discharges one, and no release operation exists.
 *
 * A fact whose child is its own parent graph is not a fact: owning oneself
 * is refused. A live reference to the parent graph is not a fact at all, and
 * is allowed.
 */
export default class OwnershipFact {
  readonly parent: GraphIdentity;
  readonly owner: ReferenceOwner;
  readonly slot: AttachmentKey;
  readonly attachment: ReferenceAttachmentId;
  readonly reference: OwnedGraphReference;

  constructor(parts: OwnershipFactParts) {
    requireParts(parts);
    requireOtherGraph(parts);
    this.parent = parts.parent;
    this.owner = parts.owner;
    this.slot = parts.slot;
    this.attachment = parts.attachment;
    this.reference = parts.reference;
    Object.freeze(this);
  }

  /** The child manifest commitment that this fact pins and retains. */
  get commitment(): ManifestCommitment {
    return this.reference.commitment;
  }

  /** True when `owner` is this fact's owner position. */
  isOwnedBy(owner: ReferenceOwner): boolean {
    if (this.owner instanceof NodeRecord) {
      return owner instanceof NodeRecord && owner.equals(this.owner);
    }
    return owner instanceof EdgeRecord && owner.equals(this.owner);
  }

  /** True when `other` relates the same owner position and slot. */
  sharesSlot(other: OwnershipFact): boolean {
    return other.parent.equals(this.parent) && this.isOwnedBy(other.owner) && other.slot.equals(this.slot);
  }

  /** True when `other` is the same fact: equal attachment identity and equal parts. */
  equals(other: OwnershipFact): boolean {
    return other.attachment.equals(this.attachment) && this.sharesSlot(other) && other.reference.equals(this.reference);
  }
}

function isOwner(owner: ReferenceOwner): boolean {
  return owner instanceof NodeRecord || owner instanceof EdgeRecord;
}

function requireParts(parts: OwnershipFactParts): void {
  const checks = [
    parts.parent instanceof GraphIdentity,
    isOwner(parts.owner),
    parts.slot instanceof AttachmentKey,
    parts.attachment instanceof ReferenceAttachmentId,
    parts.reference instanceof OwnedGraphReference,
  ];
  if (checks.includes(false)) {
    throw new GraphReferenceError(
      'An ownership fact needs a parent graph, a node or edge owner, a slot key, an attachment id and an owned reference',
      'E_GRAPH_REFERENCE_INVALID',
    );
  }
}

function requireOtherGraph(parts: OwnershipFactParts): void {
  if (parts.reference.graph.equals(parts.parent)) {
    throw new GraphReferenceError('A graph cannot own itself', 'E_GRAPH_REFERENCE_SELF_OWNED', {
      context: { graph: parts.parent.toString() },
    });
  }
}
