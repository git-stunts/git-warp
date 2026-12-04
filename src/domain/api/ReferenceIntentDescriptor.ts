import WarpError from '../errors/WarpError.ts';
import GraphReference from '../graph/reference/GraphReference.ts';
import GraphReferenceWireBoundary, { type GraphReferenceWire } from '../graph/reference/GraphReferenceWireBoundary.ts';
import { requireNonEmptyString } from '../utils/scalarValidation.ts';

export const REFERENCE_ATTACH: 'reference.attach' = 'reference.attach';

/** A graph reference attached to one slot of a node. */
export type NodeReferenceIntentFields = {
  readonly subject: string;
  readonly slot: string;
  readonly reference: GraphReference;
};

/** A graph reference attached to one slot of an edge. */
export type EdgeReferenceIntentFields = {
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly slot: string;
  readonly reference: GraphReference;
};

/**
 * The descriptor of a `reference.attach` intent (#819). The reference is
 * held as its typed wire fields, so the descriptor is plain data: its
 * canonical bytes name every part of the reference, including the private
 * authority and capability parts that the class does not enumerate.
 */
export type ReferenceIntentDescriptor =
  | { readonly kind: typeof REFERENCE_ATTACH; readonly subject: string; readonly slot: string; readonly reference: GraphReferenceWire }
  | {
    readonly kind: typeof REFERENCE_ATTACH;
    readonly from: string;
    readonly to: string;
    readonly label: string;
    readonly slot: string;
    readonly reference: GraphReferenceWire;
  };

/** True for the descriptor of a `reference.attach` intent. */
export function isReferenceIntentDescriptor(descriptor: { readonly kind: string }): descriptor is ReferenceIntentDescriptor {
  return descriptor.kind === REFERENCE_ATTACH;
}

/** The descriptor of an attach of a validated reference. */
export function referenceIntentDescriptor(fields: NodeReferenceIntentFields | EdgeReferenceIntentFields): ReferenceIntentDescriptor {
  if (!(fields.reference instanceof GraphReference)) {
    throw invalidReference();
  }
  return ownerDescriptor(fields, GraphReferenceWireBoundary.wireOf(fields.reference));
}

/** The same descriptor, with its owner, slot and reference wire checked again. */
export function normalizeReferenceDescriptor(descriptor: ReferenceIntentDescriptor): ReferenceIntentDescriptor {
  return ownerDescriptor(descriptor, normalizedWire(descriptor.reference));
}

function ownerDescriptor(
  fields: { readonly slot: string } & ({ readonly subject: string } | { readonly from: string; readonly to: string; readonly label: string }),
  reference: GraphReferenceWire,
): ReferenceIntentDescriptor {
  requireNonEmptyString(fields.slot, 'intent.slot');
  if ('subject' in fields) {
    requireNonEmptyString(fields.subject, 'intent.subject');
    return Object.freeze({ kind: REFERENCE_ATTACH, subject: fields.subject, slot: fields.slot, reference });
  }
  requireNonEmptyString(fields.from, 'intent.from');
  requireNonEmptyString(fields.to, 'intent.to');
  requireNonEmptyString(fields.label, 'intent.label');
  return Object.freeze({ kind: REFERENCE_ATTACH, from: fields.from, to: fields.to, label: fields.label, slot: fields.slot, reference });
}

/** The wire of the reference that `wire` describes; any wire the reference constructors refuse is an invalid intent. */
function normalizedWire(wire: GraphReferenceWire): GraphReferenceWire {
  try {
    return GraphReferenceWireBoundary.wireOf(GraphReferenceWireBoundary.referenceOf(wire));
  } catch {
    throw invalidReference();
  }
}

function invalidReference(): WarpError {
  return new WarpError('A reference.attach intent needs an owned or live graph reference', 'E_INTENT_REFERENCE');
}
