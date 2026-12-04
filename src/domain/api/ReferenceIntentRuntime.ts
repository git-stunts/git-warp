import EdgeRecord from '../graph/EdgeRecord.ts';
import NodeRecord from '../graph/NodeRecord.ts';
import GraphReferenceWireBoundary from '../graph/reference/GraphReferenceWireBoundary.ts';
import type { ReferenceOwner } from '../graph/reference/OwnershipFact.ts';
import type { PatchBuilder } from '../services/PatchBuilder.ts';
import ReferenceAttach from '../types/ops/ReferenceAttach.ts';
import type { PatchOp } from '../types/ops/unions.ts';
import type { ConeWriteEdgeTarget } from '../services/cone/ConeWriteTargets.ts';
import Intent from './Intent.ts';
import type { ReferenceIntentDescriptor } from './ReferenceIntentDescriptor.ts';

/** The entities a `reference.attach` must observe before it lowers: the owner, and an edge owner's endpoints. */
export type ReferenceWriteTargets = { readonly nodes: readonly string[]; readonly edges: readonly ConeWriteEdgeTarget[] };

/** Lowers one `reference.attach` intent into one `ReferenceAttach` through the patch builder's admission checks (#819). */
export function applyReferenceIntentToPatch(descriptor: ReferenceIntentDescriptor, patch: PatchBuilder): void {
  patch.attachReference(ownerOf(descriptor), descriptor.slot, GraphReferenceWireBoundary.referenceOf(descriptor.reference));
}

/** The `reference.attach` intent that `operation` publishes; null for any other operation. */
export function referenceIntentFromOperation(operation: PatchOp): Intent | null {
  if (!(operation instanceof ReferenceAttach)) {
    return null;
  }
  const { owner, slot, reference } = operation.parts;
  return owner instanceof NodeRecord
    ? Intent.attachReference({ subject: owner.id.toString(), slot: slot.toString(), reference })
    : Intent.attachEdgeReference({ from: owner.from.toString(), to: owner.to.toString(), label: owner.typeId.toString(), slot: slot.toString(), reference });
}

/** True when `operation` attaches exactly the requested reference to exactly the requested slot. */
export function referenceIntentMatchesOperation(descriptor: ReferenceIntentDescriptor, operation: PatchOp | undefined): boolean {
  if (!(operation instanceof ReferenceAttach)) {
    return false;
  }
  const { owner, slot, reference } = operation.parts;
  return slot.toString() === descriptor.slot
    && sameOwner(owner, ownerOf(descriptor))
    && reference.equals(GraphReferenceWireBoundary.referenceOf(descriptor.reference));
}

/** The node or edge the intent must observe, and the endpoints of an edge owner. */
export function referenceWriteTargets(descriptor: ReferenceIntentDescriptor): ReferenceWriteTargets {
  if ('subject' in descriptor) {
    return { nodes: [descriptor.subject], edges: [] };
  }
  const { from, to, label } = descriptor;
  return { nodes: [from, to], edges: [{ from, to, label }] };
}

function ownerOf(descriptor: ReferenceIntentDescriptor): ReferenceOwner {
  return 'subject' in descriptor
    ? NodeRecord.fromLegacyNodeId(descriptor.subject)
    : EdgeRecord.fromLegacyEdge({ from: descriptor.from, to: descriptor.to, label: descriptor.label });
}

function sameOwner(left: ReferenceOwner, right: ReferenceOwner): boolean {
  if (left instanceof NodeRecord) {
    return right instanceof NodeRecord && left.equals(right);
  }
  return right instanceof EdgeRecord && left.equals(right);
}
