import WarpError from '../errors/WarpError.ts';
import InlineBinaryBudget from '../types/InlineBinaryBudget.ts';
import { isPropValue, type PropValue } from '../types/PropValue.ts';
import { compareStrings } from '../utils/StringComparison.ts';
import {
  CANONICAL_INTENT_SCHEMA,
  UNSET_MARKER,
  isUnsetMarker,
  type UnsetMarker,
} from './UnsetMarker.ts';

export type CanonicalNodeCreateDescriptor = Readonly<{
  readonly schema: typeof CANONICAL_INTENT_SCHEMA;
  readonly kind: 'node.create';
  readonly id: string;
  readonly props?: Readonly<Record<string, PropValue>>;
}>;

export type CanonicalNodePutDescriptor = Readonly<{
  readonly schema: typeof CANONICAL_INTENT_SCHEMA;
  readonly kind: 'node.put';
  readonly id: string;
  readonly props: Readonly<Record<string, PropValue>>;
}>;

export type CanonicalNodePatchDescriptor = Readonly<{
  readonly schema: typeof CANONICAL_INTENT_SCHEMA;
  readonly kind: 'node.patch';
  readonly id: string;
  readonly props: Readonly<Record<string, PropValue | UnsetMarker>>;
}>;

export type CanonicalNodeRemoveDescriptor = Readonly<{
  readonly schema: typeof CANONICAL_INTENT_SCHEMA;
  readonly kind: 'node.remove';
  readonly id: string;
}>;

export type CanonicalEdgeLinkDescriptor = Readonly<{
  readonly schema: typeof CANONICAL_INTENT_SCHEMA;
  readonly kind: 'edge.link';
  readonly from: string;
  readonly label: string;
  readonly to: string;
}>;

export type CanonicalEdgeUnlinkDescriptor = Readonly<{
  readonly schema: typeof CANONICAL_INTENT_SCHEMA;
  readonly kind: 'edge.unlink';
  readonly from: string;
  readonly label: string;
  readonly to: string;
}>;

export type CanonicalIntentDescriptor =
  | CanonicalNodeCreateDescriptor
  | CanonicalNodePutDescriptor
  | CanonicalNodePatchDescriptor
  | CanonicalNodeRemoveDescriptor
  | CanonicalEdgeLinkDescriptor
  | CanonicalEdgeUnlinkDescriptor;

export type CanonicalIntentKind = CanonicalIntentDescriptor['kind'];

const CANONICAL_NODE_CREATE_KEYS = new Set(['schema', 'kind', 'id', 'props']);
const CANONICAL_NODE_PROPS_KEYS = new Set(['schema', 'kind', 'id', 'props']);
const CANONICAL_NODE_REMOVE_KEYS = new Set(['schema', 'kind', 'id']);
const CANONICAL_EDGE_KEYS = new Set(['schema', 'kind', 'from', 'label', 'to']);

type CanonicalParser = (raw: object) => CanonicalIntentDescriptor;

const CANONICAL_PARSERS: ReadonlyMap<string, CanonicalParser> = new Map<string, CanonicalParser>([
  ['node.create', parseNodeCreate],
  ['node.put', parseNodePut],
  ['node.patch', parseNodePatch],
  ['node.remove', parseNodeRemove],
  ['edge.link', parseEdgeLink],
  ['edge.unlink', parseEdgeUnlink],
]);

/** True when a runtime value is a non-array object carrying an own `schema` field. */
export function hasCanonicalSchemaField<T>(value: T): boolean {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && !(value instanceof Uint8Array)
    && Object.hasOwn(value, 'schema');
}

/** True when a validated IntentDescriptor is a canonical versioned descriptor. */
export function isCanonicalIntentDescriptor(
  descriptor: { readonly kind: string },
): descriptor is CanonicalIntentDescriptor {
  return 'schema' in descriptor;
}

export function canonicalNodeCreateDescriptor(
  id: string,
  props?: Readonly<Record<string, PropValue>>,
): CanonicalNodeCreateDescriptor {
  const checkedId = requireCanonicalString(id, 'intent.id');
  if (props === undefined) {
    return Object.freeze({ schema: CANONICAL_INTENT_SCHEMA, kind: 'node.create', id: checkedId });
  }
  return Object.freeze({
    schema: CANONICAL_INTENT_SCHEMA,
    kind: 'node.create',
    id: checkedId,
    props: normalizeCleanProps(props),
  });
}

export function canonicalNodePutDescriptor(
  id: string,
  props: Readonly<Record<string, PropValue>>,
): CanonicalNodePutDescriptor {
  return Object.freeze({
    schema: CANONICAL_INTENT_SCHEMA,
    kind: 'node.put',
    id: requireCanonicalString(id, 'intent.id'),
    props: normalizeCleanProps(props),
  });
}

export function canonicalNodePatchDescriptor(
  id: string,
  props: Readonly<Record<string, PropValue | UnsetMarker>>,
): CanonicalNodePatchDescriptor {
  return Object.freeze({
    schema: CANONICAL_INTENT_SCHEMA,
    kind: 'node.patch',
    id: requireCanonicalString(id, 'intent.id'),
    props: normalizePatchProps(props),
  });
}

export function canonicalNodeRemoveDescriptor(id: string): CanonicalNodeRemoveDescriptor {
  return Object.freeze({
    schema: CANONICAL_INTENT_SCHEMA,
    kind: 'node.remove',
    id: requireCanonicalString(id, 'intent.id'),
  });
}

export function canonicalEdgeLinkDescriptor(
  from: string,
  label: string,
  to: string,
): CanonicalEdgeLinkDescriptor {
  return Object.freeze({
    schema: CANONICAL_INTENT_SCHEMA,
    kind: 'edge.link',
    from: requireCanonicalString(from, 'intent.from'),
    label: requireCanonicalString(label, 'intent.label'),
    to: requireCanonicalString(to, 'intent.to'),
  });
}

export function canonicalEdgeUnlinkDescriptor(
  from: string,
  label: string,
  to: string,
): CanonicalEdgeUnlinkDescriptor {
  return Object.freeze({
    schema: CANONICAL_INTENT_SCHEMA,
    kind: 'edge.unlink',
    from: requireCanonicalString(from, 'intent.from'),
    label: requireCanonicalString(label, 'intent.label'),
    to: requireCanonicalString(to, 'intent.to'),
  });
}

/** Validates and normalizes an untrusted canonical `git-warp.intent/v1` descriptor object. */
export function normalizeCanonicalDescriptor(raw: object): CanonicalIntentDescriptor {
  requirePlainDataObject(raw, 'Canonical intent descriptor must be a plain object', 'E_INTENT_DESCRIPTOR');
  assertCanonicalSchema(Reflect.get(raw, 'schema'));
  return parseCanonicalByKind(raw, Reflect.get(raw, 'kind'));
}

function describeToken<T>(value: T): string {
  return typeof value === 'string' ? value : typeof value;
}

function assertCanonicalSchema<T>(schema: T): void {
  if (schema !== CANONICAL_INTENT_SCHEMA) {
    throw new WarpError(`Unsupported intent schema '${describeToken(schema)}'`, 'E_INTENT_SCHEMA');
  }
}

function parseCanonicalByKind<T>(raw: object, kind: T): CanonicalIntentDescriptor {
  const parser = typeof kind === 'string' ? CANONICAL_PARSERS.get(kind) : undefined;
  if (parser === undefined) {
    throw new WarpError(`Unsupported canonical intent kind '${describeToken(kind)}'`, 'E_INTENT_KIND');
  }
  return parser(raw);
}

function parseNodeCreate(raw: object): CanonicalNodeCreateDescriptor {
  assertAllowedKeys(raw, CANONICAL_NODE_CREATE_KEYS);
  const id = requireCanonicalString(Reflect.get(raw, 'id'), 'intent.id');
  if (!Object.hasOwn(raw, 'props')) {
    return Object.freeze({ schema: CANONICAL_INTENT_SCHEMA, kind: 'node.create', id });
  }
  return parseOptionalCreateProps(id, Reflect.get(raw, 'props'));
}

function parseOptionalCreateProps<T>(id: string, props: T): CanonicalNodeCreateDescriptor {
  if (props === undefined) {
    return Object.freeze({ schema: CANONICAL_INTENT_SCHEMA, kind: 'node.create', id });
  }
  return Object.freeze({
    schema: CANONICAL_INTENT_SCHEMA,
    kind: 'node.create',
    id,
    props: normalizeCleanProps(props),
  });
}

function parseNodePut(raw: object): CanonicalNodePutDescriptor {
  assertAllowedKeys(raw, CANONICAL_NODE_PROPS_KEYS);
  if (!Object.hasOwn(raw, 'props')) {
    throw new WarpError('node.put descriptor requires props', 'E_INTENT_FIELDS');
  }
  return Object.freeze({
    schema: CANONICAL_INTENT_SCHEMA,
    kind: 'node.put',
    id: requireCanonicalString(Reflect.get(raw, 'id'), 'intent.id'),
    props: normalizeCleanProps(Reflect.get(raw, 'props')),
  });
}

function parseNodePatch(raw: object): CanonicalNodePatchDescriptor {
  assertAllowedKeys(raw, CANONICAL_NODE_PROPS_KEYS);
  if (!Object.hasOwn(raw, 'props')) {
    throw new WarpError('node.patch descriptor requires props', 'E_INTENT_FIELDS');
  }
  return Object.freeze({
    schema: CANONICAL_INTENT_SCHEMA,
    kind: 'node.patch',
    id: requireCanonicalString(Reflect.get(raw, 'id'), 'intent.id'),
    props: normalizePatchProps(Reflect.get(raw, 'props')),
  });
}

function parseNodeRemove(raw: object): CanonicalNodeRemoveDescriptor {
  assertAllowedKeys(raw, CANONICAL_NODE_REMOVE_KEYS);
  return Object.freeze({
    schema: CANONICAL_INTENT_SCHEMA,
    kind: 'node.remove',
    id: requireCanonicalString(Reflect.get(raw, 'id'), 'intent.id'),
  });
}

function parseEdgeLink(raw: object): CanonicalEdgeLinkDescriptor {
  assertAllowedKeys(raw, CANONICAL_EDGE_KEYS);
  return Object.freeze({
    schema: CANONICAL_INTENT_SCHEMA,
    kind: 'edge.link',
    from: requireCanonicalString(Reflect.get(raw, 'from'), 'intent.from'),
    label: requireCanonicalString(Reflect.get(raw, 'label'), 'intent.label'),
    to: requireCanonicalString(Reflect.get(raw, 'to'), 'intent.to'),
  });
}

function parseEdgeUnlink(raw: object): CanonicalEdgeUnlinkDescriptor {
  assertAllowedKeys(raw, CANONICAL_EDGE_KEYS);
  return Object.freeze({
    schema: CANONICAL_INTENT_SCHEMA,
    kind: 'edge.unlink',
    from: requireCanonicalString(Reflect.get(raw, 'from'), 'intent.from'),
    label: requireCanonicalString(Reflect.get(raw, 'label'), 'intent.label'),
    to: requireCanonicalString(Reflect.get(raw, 'to'), 'intent.to'),
  });
}

function assertAllowedKeys(raw: object, allowed: ReadonlySet<string>): void {
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (!allowed.has(key)) {
      throw new WarpError(`Canonical intent descriptor contains unexpected field '${key}'`, 'E_INTENT_DESCRIPTOR');
    }
  }
}

function isPlainObjectTag(value: object): boolean {
  return !Array.isArray(value)
    && !ArrayBuffer.isView(value)
    && Object.prototype.toString.call(value) === '[object Object]';
}

function isPlainObjectCandidate<T>(value: T): value is T & object {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  return isPlainObjectTag(value);
}

function hasPlainPrototype(value: object): boolean {
  const prototype = Reflect.getPrototypeOf(value);
  return prototype === null || Reflect.getPrototypeOf(prototype) === null;
}

function hasOnlyOwnDataDescriptors(value: object): boolean {
  if (Object.getOwnPropertySymbols(value).length > 0) {
    return false;
  }
  return Object.values(Object.getOwnPropertyDescriptors(value)).every(isOwnDataDescriptor);
}

function isOwnDataDescriptor(descriptor: PropertyDescriptor): boolean {
  return Object.hasOwn(descriptor, 'value')
    && descriptor.enumerable === true
    && descriptor.get === undefined
    && descriptor.set === undefined;
}

function requirePlainDataObject<T>(value: T, message: string, code: string): object {
  if (!isPlainObjectCandidate(value) || !hasPlainPrototype(value) || !hasOnlyOwnDataDescriptors(value)) {
    throw new WarpError(message, code);
  }
  return value;
}

function requireCanonicalString<T>(value: T, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new WarpError(`${field} must be a non-empty string`, 'E_INTENT_FIELDS');
  }
  return value;
}

function buildNullProtoRecord<TValue>(
  entries: ReadonlyArray<readonly [string, TValue]>,
): Readonly<Record<string, TValue>> {
  const record: Record<string, TValue> = Object.fromEntries(entries);
  Object.setPrototypeOf(record, null);
  return Object.freeze(record);
}

function normalizeCleanEntry<T>(key: string, value: T): readonly [string, PropValue] {
  requireCanonicalString(key, 'intent.props key');
  if (isUnsetMarker(value)) {
    throw new WarpError('Intent.unset() is only valid in node.patch', 'E_INTENT_VALUE');
  }
  if (!isPropValue(value)) {
    throw new WarpError('Intent value must be property-compatible data', 'E_INTENT_VALUE');
  }
  return [key, InlineBinaryBudget.copy(value)];
}

function normalizeCleanProps<T>(raw: T): Readonly<Record<string, PropValue>> {
  const checked = requirePlainDataObject(raw, 'Intent props must be a plain property record', 'E_INTENT_FIELDS');
  const keys = Object.keys(checked).sort(compareStrings);
  const entries = keys.map((key) => normalizeCleanEntry(key, Reflect.get(checked, key)));
  return buildNullProtoRecord(entries);
}

function normalizePatchEntry<T>(key: string, value: T): readonly [string, PropValue | UnsetMarker] {
  requireCanonicalString(key, 'intent.props key');
  if (isUnsetMarker(value)) {
    return [key, UNSET_MARKER];
  }
  return [key, requireCleanPropValue(value)];
}

function normalizePatchProps<T>(raw: T): Readonly<Record<string, PropValue | UnsetMarker>> {
  const checked = requirePlainDataObject(raw, 'Intent props must be a plain property record', 'E_INTENT_FIELDS');
  const keys = Object.keys(checked).sort(compareStrings);
  const entries = keys.map((key) => normalizePatchEntry(key, Reflect.get(checked, key)));
  return buildNullProtoRecord(entries);
}

function requireCleanPropValue<T>(value: T): PropValue {
  if (isPropValue(value)) {
    return InlineBinaryBudget.copy(value);
  }
  throw new WarpError('Intent value must be property-compatible data or Intent.unset()', 'E_INTENT_VALUE');
}
