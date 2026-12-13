import { contentIntentMatchesOperations, CONTENT_INTENT_OPERATION_COUNT } from './ContentIntentRuntime.ts';
import type { Dot } from '../crdt/Dot.ts';
import WarpError from '../errors/WarpError.ts';
import { allocateEntitySubject } from '../services/PatchBuilderEntity.ts';
import type { EntityCapturePayload } from '../types/EntityCapturePayload.ts';
import type Patch from '../types/Patch.ts';
import { isPropValue, propValuesEqual, type PropValue } from '../types/PropValue.ts';
import EdgeAdd from '../types/ops/EdgeAdd.ts';
import EdgeRemove from '../types/ops/EdgeRemove.ts';
import NodeAdd from '../types/ops/NodeAdd.ts';
import NodePropSet from '../types/ops/NodePropSet.ts';
import NodeRemove from '../types/ops/NodeRemove.ts';
import PropSet from '../types/ops/PropSet.ts';
import PropertyClear from '../types/ops/PropertyClear.ts';
import type { PatchOp } from '../types/ops/unions.ts';
import { compareStrings } from '../utils/StringComparison.ts';
import { isCanonicalIntentDescriptor, type CanonicalIntentDescriptor } from './CanonicalIntentDescriptor.ts';
import { isContentIntentDescriptor, type ContentIntentDescriptor, type IntentDescriptor, type default as Intent } from './Intent.ts';
import type IntentSequence from './IntentSequence.ts';
import { isReferenceIntentDescriptor, type ReferenceIntentDescriptor } from './ReferenceIntentDescriptor.ts';
import { referenceIntentMatchesOperation } from './ReferenceIntentRuntime.ts';
import { isUnsetMarker } from './UnsetMarker.ts';

export type PublishedEntityCoordinate = Readonly<{
  readonly dot: Dot;
  readonly intent: Intent;
  readonly opIndex: number;
  readonly subject: string;
}>;

class PublicationCursor {
  readonly #entities: PublishedEntityCoordinate[] = [];
  readonly #operations: readonly PatchOp[];
  readonly #addedInBatch = new Set<string>();
  #position = 0;

  constructor(operations: readonly PatchOp[]) {
    this.#operations = operations;
  }

  get entities(): readonly PublishedEntityCoordinate[] {
    return Object.freeze([...this.#entities]);
  }

  get position(): number {
    return this.#position;
  }

  current(): PatchOp | undefined {
    return this.#operations[this.#position];
  }

  isAddedAndAlive(nodeId: string): boolean {
    return this.#addedInBatch.has(nodeId);
  }

  take(intent: Intent): PatchOp {
    const operation = this.current();
    if (operation === undefined) {
      throw publicationError(intent, 'Published write ended before its requested Intents');
    }
    this.#position += 1;
    if (operation instanceof NodeAdd) {
      this.#addedInBatch.add(operation.node);
    } else if (operation instanceof NodeRemove) {
      this.#addedInBatch.delete(operation.node);
    }
    return operation;
  }

  recordEntity(coordinate: PublishedEntityCoordinate): void {
    this.#entities.push(Object.freeze(coordinate));
  }

  requireComplete(): void {
    if (this.#position !== this.#operations.length) {
      throw new WarpError(
        'Published write contains operations outside its requested Intents',
        'E_WRITE_INTENT_PUBLICATION',
      );
    }
  }
}

type NodeAddIntentDescriptor = Extract<IntentDescriptor, { readonly kind: 'node.add' }>;
type NodeRemoveIntentDescriptor = Extract<IntentDescriptor, { readonly kind: 'node.remove' }>;
type NodeIntentDescriptor = NodeAddIntentDescriptor | NodeRemoveIntentDescriptor;
type EdgeAddIntentDescriptor = Extract<IntentDescriptor, { readonly kind: 'edge.add' }>;
type EdgeRemoveIntentDescriptor = Extract<IntentDescriptor, { readonly kind: 'edge.remove' }>;
type EdgeIntentDescriptor = EdgeAddIntentDescriptor | EdgeRemoveIntentDescriptor;
type PropertyIntentDescriptor = Extract<IntentDescriptor, { readonly kind: 'property.set' }>;
type EntityIntentDescriptor = Extract<IntentDescriptor, { readonly kind: 'entity.add' }>;
type PayloadIntentDescriptor = PropertyIntentDescriptor | EntityIntentDescriptor;
type EntityPropertiesInspection = Readonly<{
  readonly cursor: PublicationCursor;
  readonly intent: Intent;
  readonly properties: EntityCapturePayload;
  readonly subject: string;
}>;

/** Validates that the published patch is the exact ordered write request. */
export function inspectPublishedIntentSequence(
  sequence: IntentSequence,
  patch: Patch,
): readonly PublishedEntityCoordinate[] {
  const cursor = new PublicationCursor(patch.ops);
  for (const intent of sequence.intents) {
    inspectIntent(cursor, intent);
  }
  cursor.requireComplete();
  return cursor.entities;
}

function inspectIntent(cursor: PublicationCursor, intent: Intent): void {
  const { descriptor } = intent;
  if (isContentIntentDescriptor(descriptor)) {
    const operations = Array.from({ length: CONTENT_INTENT_OPERATION_COUNT }, () => cursor.take(intent));
    if (!contentIntentMatchesOperations(descriptor, operations)) {
      throw publicationError(intent, 'Published attachment does not match its requested owner and metadata');
    }
    return;
  }
  if (isReferenceIntentDescriptor(descriptor)) {
    inspectReferenceIntent(cursor, intent, descriptor);
    return;
  }
  inspectStructuralIntent(cursor, intent, descriptor);
}

function inspectReferenceIntent(cursor: PublicationCursor, intent: Intent, descriptor: ReferenceIntentDescriptor): void {
  if (!referenceIntentMatchesOperation(descriptor, cursor.take(intent))) {
    throw publicationError(intent, 'Published graph reference attach does not match its requested slot and reference');
  }
}

function inspectStructuralIntent(cursor: PublicationCursor, intent: Intent, descriptor: Exclude<IntentDescriptor, ReferenceIntentDescriptor | ContentIntentDescriptor>): void {
  if (isCanonicalIntentDescriptor(descriptor)) {
    inspectCanonicalIntent(cursor, intent, descriptor);
    return;
  }
  if (isNodeIntentDescriptor(descriptor)) {
    inspectNodeIntent(cursor, intent, descriptor);
    return;
  }
  if (isEdgeIntentDescriptor(descriptor)) {
    inspectEdgeIntent(cursor, intent, descriptor);
    return;
  }
  inspectPayloadIntent(cursor, intent, descriptor);
}

function inspectCanonicalIntent(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: CanonicalIntentDescriptor,
): void {
  if (descriptor.kind === 'node.create') { inspectCanonicalNodeCreate(cursor, intent, descriptor); return; }
  if (descriptor.kind === 'node.put') { inspectCanonicalNodePut(cursor, intent, descriptor); return; }
  if (descriptor.kind === 'node.patch') { inspectCanonicalNodePatch(cursor, intent, descriptor); return; }
  inspectCanonicalStructuralEdgeOrRemove(cursor, intent, descriptor);
}

function inspectCanonicalStructuralEdgeOrRemove(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.remove' | 'edge.link' | 'edge.unlink' }>,
): void {
  if (descriptor.kind === 'node.remove') {
    inspectNodeRemove(cursor, intent, descriptor);
    return;
  }
  inspectCanonicalEdgeOp(cursor, intent, descriptor);
}

function matchCanonicalEdgeOp(
  operation: PatchOp,
  kind: 'edge.link' | 'edge.unlink',
): EdgeAdd | EdgeRemove | null {
  if (kind === 'edge.link') {
    return operation instanceof EdgeAdd ? operation : null;
  }
  return operation instanceof EdgeRemove ? operation : null;
}

function inspectCanonicalEdgeOp(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'edge.link' | 'edge.unlink' }>,
): void {
  const matched = matchCanonicalEdgeOp(cursor.take(intent), descriptor.kind);
  if (matched === null || !edgeFieldsMatch(matched, descriptor)) {
    const label = descriptor.kind === 'edge.link' ? 'link' : 'unlink';
    throw publicationError(intent, `Published edge ${label} does not match its requested edge`);
  }
}

function inspectCanonicalNodeCreate(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.create' }>,
): void {
  const leading = cursor.take(intent);
  if (!(leading instanceof NodeAdd) || leading.node !== descriptor.id) {
    throw publicationError(intent, 'Published node.create does not begin with matching NodeAdd');
  }
  if (descriptor.props !== undefined) {
    inspectEntityProperties({ cursor, intent, subject: descriptor.id, properties: descriptor.props });
  }
}

function isPutTrailingClear(
  operation: PatchOp | undefined,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.put' }>,
): operation is PropertyClear {
  return operation instanceof PropertyClear
    && operation.node === descriptor.id
    && !Object.hasOwn(descriptor.props, operation.key);
}

function consumePutTrailingClears(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.put' }>,
): void {
  let previousKey: string | null = null;
  let current = cursor.current();
  while (isPutTrailingClear(current, descriptor)) {
    if (previousKey !== null && compareStrings(previousKey, current.key) >= 0) {
      throw publicationError(intent, 'Published node.put property clears are not strictly sorted');
    }
    previousKey = current.key;
    cursor.take(intent);
    current = cursor.current();
  }
}

function inspectCanonicalNodePut(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.put' }>,
): void {
  if (!cursor.isAddedAndAlive(descriptor.id)) {
    const leading = cursor.take(intent);
    if (!(leading instanceof NodeAdd) || leading.node !== descriptor.id) {
      throw publicationError(intent, 'Published node.put does not begin with matching NodeAdd');
    }
  }
  inspectEntityProperties({ cursor, intent, subject: descriptor.id, properties: descriptor.props });
  consumePutTrailingClears(cursor, intent, descriptor);
}

function requirePropertyClearOperation(
  operation: PatchOp,
  intent: Intent,
  expected: Readonly<{ readonly subject: string; readonly key: string }>,
): void {
  if (!(operation instanceof PropertyClear) || operation.node !== expected.subject || operation.key !== expected.key) {
    throw publicationError(intent, 'Published property clear does not match its requested unset');
  }
}

function inspectCanonicalNodePatch(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.patch' }>,
): void {
  for (const [key, value] of Object.entries(descriptor.props)) {
    if (isUnsetMarker(value)) {
      requirePropertyClearOperation(cursor.take(intent), intent, { subject: descriptor.id, key });
    } else {
      requirePropertyOperation(cursor.take(intent), intent, { key, subject: descriptor.id, value });
    }
  }
}

function inspectNodeIntent(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: NodeIntentDescriptor,
): void {
  if (descriptor.kind === 'node.add') {
    inspectNodeAdd(cursor, intent, descriptor);
    return;
  }
  inspectNodeRemove(cursor, intent, descriptor);
}

function inspectNodeAdd(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: NodeAddIntentDescriptor,
): void {
  const operation = cursor.take(intent);
  if (!(operation instanceof NodeAdd) || operation.node !== descriptor.subject) {
    throw publicationError(intent, 'Published node addition does not match its requested subject');
  }
}

function inspectNodeRemove(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: NodeRemoveIntentDescriptor,
): void {
  const subject = 'id' in descriptor ? descriptor.id : descriptor.subject;
  consumeCascadingEdgeRemovals(cursor, intent, subject);
  const operation = cursor.take(intent);
  if (!(operation instanceof NodeRemove) || operation.node !== subject) {
    throw publicationError(intent, 'Published node removal does not match its requested subject');
  }
}

function isNodeIntentDescriptor(
  descriptor: IntentDescriptor,
): descriptor is NodeIntentDescriptor {
  return descriptor.kind === 'node.add' || descriptor.kind === 'node.remove';
}

function consumeCascadingEdgeRemovals(
  cursor: PublicationCursor,
  intent: Intent,
  subject: string,
): void {
  while (cursor.current() instanceof EdgeRemove) {
    const operation = cursor.take(intent);
    if (!(operation instanceof EdgeRemove) || !touchesSubject(operation, subject)) {
      throw publicationError(intent, 'Published node removal contains an unrelated edge removal');
    }
  }
}

function touchesSubject(
  operation: EdgeRemove,
  subject: string,
): boolean {
  return operation.from === subject || operation.to === subject;
}

function inspectEdgeIntent(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: EdgeIntentDescriptor,
): void {
  if (descriptor.kind === 'edge.add') {
    inspectEdgeAdd(cursor, intent, descriptor);
    return;
  }
  inspectEdgeRemove(cursor, intent, descriptor);
}

function inspectEdgeAdd(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: EdgeAddIntentDescriptor,
): void {
  const operation = cursor.take(intent);
  if (!(operation instanceof EdgeAdd) || !edgeFieldsMatch(operation, descriptor)) {
    throw publicationError(intent, 'Published edge addition does not match its requested edge');
  }
}

function inspectEdgeRemove(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: EdgeRemoveIntentDescriptor,
): void {
  const operation = cursor.take(intent);
  if (!(operation instanceof EdgeRemove) || !edgeFieldsMatch(operation, descriptor)) {
    throw publicationError(intent, 'Published edge removal does not match its requested edge');
  }
}

function isEdgeIntentDescriptor(
  descriptor: IntentDescriptor,
): descriptor is EdgeIntentDescriptor {
  return descriptor.kind === 'edge.add' || descriptor.kind === 'edge.remove';
}

function edgeFieldsMatch(
  operation: EdgeAdd | EdgeRemove,
  descriptor: Readonly<{ from: string; label: string; to: string }>,
): boolean {
  return (
    operation.from === descriptor.from &&
    operation.to === descriptor.to &&
    operation.label === descriptor.label
  );
}

function inspectPayloadIntent(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: PayloadIntentDescriptor,
): void {
  if (descriptor.kind === 'property.set') {
    inspectPropertySet(cursor, intent, descriptor);
    return;
  }
  inspectEntityAdd(cursor, intent, descriptor);
}

function inspectPropertySet(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: PropertyIntentDescriptor,
): void {
  requirePropertyOperation(cursor.take(intent), intent, {
    key: descriptor.key,
    subject: descriptor.subject,
    value: descriptor.value,
  });
}

function inspectEntityAdd(
  cursor: PublicationCursor,
  intent: Intent,
  descriptor: EntityIntentDescriptor,
): void {
  const opIndex = cursor.position;
  const leading = cursor.take(intent);
  if (!(leading instanceof NodeAdd)) {
    throw publicationError(intent, 'Published entity does not begin with a causal NodeAdd');
  }
  const subject = requestedEntitySubject(descriptor, leading.dot);
  if (leading.node !== subject) {
    throw publicationError(intent, 'Published entity subject does not match its request');
  }
  inspectEntityProperties({ cursor, intent, subject, properties: descriptor.properties });
  cursor.recordEntity({ dot: leading.dot, intent, opIndex, subject });
}

function requestedEntitySubject(
  descriptor: EntityIntentDescriptor,
  dot: Dot,
): string {
  return 'subject' in descriptor
    ? descriptor.subject
    : allocateEntitySubject(descriptor.namespace, dot);
}

function inspectEntityProperties(fields: EntityPropertiesInspection): void {
  const { cursor, intent, subject, properties } = fields;
  for (const [key, value] of Object.entries(properties)) {
    requirePropertyOperation(cursor.take(intent), intent, { key, subject, value });
  }
}

function requirePropertyOperation(
  operation: PatchOp,
  intent: Intent,
  expected: Readonly<{ key: string; subject: string; value: PropValue }>,
): void {
  if (!isNodePropertyOperation(operation) || !isPropValue(operation.value)) {
    throw publicationError(intent, 'Published property write is not a node property operation');
  }
  if (!propertyOperationMatches(operation, operation.value, expected)) {
    throw publicationError(intent, 'Published property write does not match its request');
  }
}

function propertyOperationMatches(
  operation: NodePropSet | PropSet,
  value: PropValue,
  expected: Readonly<{ key: string; subject: string; value: PropValue }>,
): boolean {
  return (
    operation.node === expected.subject &&
    operation.key === expected.key &&
    propValuesEqual(value, expected.value)
  );
}

function isNodePropertyOperation(
  operation: PatchOp,
): operation is NodePropSet | PropSet {
  return operation instanceof NodePropSet || operation instanceof PropSet;
}

function publicationError(intent: Intent, message: string): WarpError {
  const code = intent.kind === 'entity.add'
    ? 'E_WRITE_ENTITY_OCCURRENCE'
    : 'E_WRITE_INTENT_PUBLICATION';
  return new WarpError(message, code);
}
