/**
 * Canonical versioned unset marker (`git-warp.intent/v1`, `property.unset`)
 * used inside `node.patch` intents to clear a property without overloading
 * `null` or `undefined`.
 */

export const CANONICAL_INTENT_SCHEMA = 'git-warp.intent/v1' as const;
export const UNSET_MARKER_KIND = 'property.unset' as const;

export type UnsetMarker = Readonly<{
  readonly schema: typeof CANONICAL_INTENT_SCHEMA;
  readonly kind: typeof UNSET_MARKER_KIND;
}>;

export const UNSET_MARKER: UnsetMarker = Object.freeze({
  schema: CANONICAL_INTENT_SCHEMA,
  kind: UNSET_MARKER_KIND,
});

function isDataDescriptor(descriptor: PropertyDescriptor | undefined): boolean {
  return descriptor !== undefined
    && Object.hasOwn(descriptor, 'value')
    && descriptor.enumerable === true
    && descriptor.get === undefined
    && descriptor.set === undefined;
}

function hasPlainPrototype(value: object): boolean {
  const prototype = Reflect.getPrototypeOf(value);
  return prototype === null || Reflect.getPrototypeOf(prototype) === null;
}

function isPlainObjectTag(value: object): boolean {
  return !Array.isArray(value)
    && !ArrayBuffer.isView(value)
    && Object.prototype.toString.call(value) === '[object Object]';
}

function isPlainRecordObject<T>(value: T): value is T & object {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  return isPlainObjectTag(value) && hasPlainPrototype(value);
}

function hasExactDataField(value: object, key: string, expected: string): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return isDataDescriptor(descriptor) && descriptor?.value === expected;
}

function hasExactUnsetFields(value: object): boolean {
  if (Object.getOwnPropertySymbols(value).length > 0 || Object.getOwnPropertyNames(value).length !== 2) {
    return false;
  }
  return hasExactDataField(value, 'schema', CANONICAL_INTENT_SCHEMA)
    && hasExactDataField(value, 'kind', UNSET_MARKER_KIND);
}

/**
 * Structurally recognizes a `git-warp.intent/v1` `property.unset` marker
 * across JSON clones, `structuredClone`, and null-prototype objects, requiring
 * exact keys with zero extra properties and zero `instanceof` checks.
 */
export function isUnsetMarker<T>(value: T): value is T & UnsetMarker {
  return isPlainRecordObject(value) && hasExactUnsetFields(value);
}
