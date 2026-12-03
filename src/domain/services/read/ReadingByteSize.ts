import OpticReading from '../../api/OpticReading.ts';
import type OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import type { OpticValue } from '../../api/OpticValue.ts';
import { textEncode } from '../../utils/bytes.ts';
import { canonicalStringify } from '../../utils/canonicalStringify.ts';
import ImmutableBytes from '../snapshot/ImmutableBytes.ts';

/**
 * The bytes a reading emits, which a read charges to its `ReadBudget` `bytes` limit: the
 * canonical size of a present property's value. A presence answer about a node or an edge
 * emits no value, so it costs no bytes.
 */
export default function readingByteSize(reading: OpticReading | OpticEdgeReading): number {
  if (!(reading instanceof OpticReading) || reading.key === null || !reading.present) {
    return 0;
  }
  return valueByteLength(reading.value);
}

function isOpticValueArray(value: OpticValue | null): value is readonly OpticValue[] {
  return Array.isArray(value);
}

function valueByteLength(value: OpticValue | null): number {
  if (value instanceof ImmutableBytes) {
    return value.length;
  }
  if (isOpticValueArray(value)) {
    return arrayByteLength(value);
  }
  if (value !== null && typeof value === 'object') {
    return objectByteLength(value);
  }
  return textEncode(canonicalStringify(value)).length;
}

function arrayByteLength(items: readonly OpticValue[]): number {
  let total = 2;
  for (const item of items) {
    total += valueByteLength(item) + 1;
  }
  return items.length > 0 ? total - 1 : 2;
}

function objectByteLength(record: { readonly [key: string]: OpticValue }): number {
  const entries = Object.entries(record);
  let total = 2;
  for (const [key, val] of entries) {
    total += textEncode(canonicalStringify(key)).length + 1 + valueByteLength(val) + 1;
  }
  return entries.length > 0 ? total - 1 : 2;
}
