import type WarpError from '../errors/WarpError.ts';
import type { EntityCapturePayload } from '../types/EntityCapturePayload.ts';
import type { PropValue } from '../types/PropValue.ts';
import EdgeAdd from '../types/ops/EdgeAdd.ts';
import EdgeRemove from '../types/ops/EdgeRemove.ts';
import NodeAdd from '../types/ops/NodeAdd.ts';
import PropertyClear from '../types/ops/PropertyClear.ts';
import type { PatchOp } from '../types/ops/unions.ts';
import { compareStrings } from '../utils/StringComparison.ts';
import type { CanonicalIntentDescriptor } from './CanonicalIntentDescriptor.ts';
import type Intent from './Intent.ts';
import { isUnsetMarker } from './UnsetMarker.ts';

export type CanonicalPublicationContext = Readonly<{
  readonly position: () => number;
  readonly intentLimit: () => number | undefined;
  readonly current: () => PatchOp | undefined;
  readonly isAddedAndAlive: (nodeId: string) => boolean;
  readonly take: (intent: Intent) => PatchOp;
  readonly inspectNodeRemove: (intent: Intent, descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.remove' }>) => void;
  readonly inspectEntityProperties: (intent: Intent, subject: string, properties: EntityCapturePayload) => void;
  readonly requirePropertyOperation: (
    operation: PatchOp,
    intent: Intent,
    expected: Readonly<{ readonly key: string; readonly subject: string; readonly value: PropValue }>,
  ) => void;
  readonly edgeFieldsMatch: (
    operation: EdgeAdd | EdgeRemove,
    descriptor: Readonly<{ readonly from: string; readonly to: string; readonly label: string }>,
  ) => boolean;
  readonly publicationError: (intent: Intent, message: string) => WarpError;
}>;

/** Verifies published patch operations for one canonical `git-warp.intent/v1` descriptor. */
export function inspectCanonicalIntent(
  ctx: CanonicalPublicationContext,
  intent: Intent,
  descriptor: CanonicalIntentDescriptor,
): void {
  if (descriptor.kind === 'node.create') { inspectCanonicalNodeCreate(ctx, intent, descriptor); return; }
  if (descriptor.kind === 'node.put') { inspectCanonicalNodePut(ctx, intent, descriptor); return; }
  if (descriptor.kind === 'node.patch') { inspectCanonicalNodePatch(ctx, intent, descriptor); return; }
  inspectCanonicalStructuralEdgeOrRemove(ctx, intent, descriptor);
}

function inspectCanonicalStructuralEdgeOrRemove(
  ctx: CanonicalPublicationContext,
  intent: Intent,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.remove' | 'edge.link' | 'edge.unlink' }>,
): void {
  if (descriptor.kind === 'node.remove') {
    ctx.inspectNodeRemove(intent, descriptor);
    return;
  }
  inspectCanonicalEdgeOp(ctx, intent, descriptor);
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
  ctx: CanonicalPublicationContext,
  intent: Intent,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'edge.link' | 'edge.unlink' }>,
): void {
  const matched = matchCanonicalEdgeOp(ctx.take(intent), descriptor.kind);
  if (matched === null || !ctx.edgeFieldsMatch(matched, descriptor)) {
    const label = descriptor.kind === 'edge.link' ? 'link' : 'unlink';
    throw ctx.publicationError(intent, `Published edge ${label} does not match its requested edge`);
  }
}

function inspectCanonicalNodeCreate(
  ctx: CanonicalPublicationContext,
  intent: Intent,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.create' }>,
): void {
  const leading = ctx.take(intent);
  if (!(leading instanceof NodeAdd) || leading.node !== descriptor.id) {
    throw ctx.publicationError(intent, 'Published node.create does not begin with matching NodeAdd');
  }
  if (descriptor.props !== undefined) {
    ctx.inspectEntityProperties(intent, descriptor.id, descriptor.props);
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
  ctx: CanonicalPublicationContext,
  intent: Intent,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.put' }>,
): void {
  const limit = ctx.intentLimit();
  if (limit !== undefined) {
    consumeBoundedPutClears({ ctx, intent, descriptor, limit });
    return;
  }
  consumeUnboundedPutClears(ctx, intent, descriptor);
}

function consumeBoundedPutClears(options: Readonly<{
  readonly ctx: CanonicalPublicationContext;
  readonly intent: Intent;
  readonly descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.put' }>;
  readonly limit: number;
}>): void {
  const { ctx, intent, descriptor, limit } = options;
  let previousKey: string | null = null;
  while (ctx.position() < limit) {
    const operation = ctx.take(intent);
    if (!isPutTrailingClear(operation, descriptor)) {
      throw ctx.publicationError(intent, 'Published node.put contains unexpected trailing operation');
    }
    previousKey = requireSortedPutClearKey(ctx, intent, { previousKey, nextKey: operation.key });
  }
}

function consumeUnboundedPutClears(
  ctx: CanonicalPublicationContext,
  intent: Intent,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.put' }>,
): void {
  let previousKey: string | null = null;
  let current = ctx.current();
  while (isPutTrailingClear(current, descriptor)) {
    if (previousKey !== null && compareStrings(previousKey, current.key) >= 0) {
      break;
    }
    previousKey = current.key;
    ctx.take(intent);
    current = ctx.current();
  }
}

function requireSortedPutClearKey(
  ctx: CanonicalPublicationContext,
  intent: Intent,
  keys: Readonly<{ readonly previousKey: string | null; readonly nextKey: string }>,
): string {
  if (keys.previousKey !== null && compareStrings(keys.previousKey, keys.nextKey) >= 0) {
    throw ctx.publicationError(intent, 'Published node.put property clears are not strictly sorted');
  }
  return keys.nextKey;
}

function inspectCanonicalNodePut(
  ctx: CanonicalPublicationContext,
  intent: Intent,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.put' }>,
): void {
  if (!ctx.isAddedAndAlive(descriptor.id)) {
    const leading = ctx.take(intent);
    if (!(leading instanceof NodeAdd) || leading.node !== descriptor.id) {
      throw ctx.publicationError(intent, 'Published node.put does not begin with matching NodeAdd');
    }
  }
  ctx.inspectEntityProperties(intent, descriptor.id, descriptor.props);
  consumePutTrailingClears(ctx, intent, descriptor);
}

function requirePropertyClearOperation(
  ctx: CanonicalPublicationContext,
  intent: Intent,
  check: Readonly<{ readonly operation: PatchOp; readonly subject: string; readonly key: string }>,
): void {
  const { operation, subject, key } = check;
  if (!(operation instanceof PropertyClear) || operation.node !== subject || operation.key !== key) {
    throw ctx.publicationError(intent, 'Published property clear does not match its requested unset');
  }
}

function inspectCanonicalNodePatch(
  ctx: CanonicalPublicationContext,
  intent: Intent,
  descriptor: Extract<CanonicalIntentDescriptor, { readonly kind: 'node.patch' }>,
): void {
  for (const [key, value] of Object.entries(descriptor.props)) {
    if (isUnsetMarker(value)) {
      requirePropertyClearOperation(ctx, intent, { operation: ctx.take(intent), subject: descriptor.id, key });
    } else {
      ctx.requirePropertyOperation(ctx.take(intent), intent, { key, subject: descriptor.id, value });
    }
  }
}
