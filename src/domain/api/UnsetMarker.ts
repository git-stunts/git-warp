/**
 * Canonical versioned unset marker (`git-warp.intent/v1`, `property.unset`)
 * used inside `node.patch` intents to clear a property without overloading
 * `null` or `undefined`.
 */

export const INTENT_SCHEMA_V1 = 'git-warp.intent/v1' as const;
export const UNSET_MARKER_KIND = 'property.unset' as const;

export type UnsetMarker = Readonly<{
  readonly schema: typeof INTENT_SCHEMA_V1;
  readonly kind: typeof UNSET_MARKER_KIND;
}>;

export const UNSET_MARKER: UnsetMarker = Object.freeze({
  schema: INTENT_SCHEMA_V1,
  kind: UNSET_MARKER_KIND,
});

export function isUnsetMarker<T>(_value: T): _value is T & UnsetMarker {
  return false;
}
