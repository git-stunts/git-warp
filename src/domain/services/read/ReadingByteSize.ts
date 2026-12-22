import FoldReading from '../../api/FoldReading.ts';
import EntityAdmission from '../../api/EntityAdmission.ts';
import OpticContentReading from '../../api/OpticContentReading.ts';
import type { OpticAnswer } from '../../api/OpticAnswer.ts';
import OpticReading from '../../api/OpticReading.ts';
import type { OpticValue } from '../../api/OpticValue.ts';
import type { Plurality } from '../../api/Plurality.ts';
import RegisterPlurality from '../../api/RegisterPlurality.ts';
import { textEncode } from '../../utils/bytes.ts';
import { canonicalStringify } from '../../utils/canonicalStringify.ts';
import ImmutableBytes from '../snapshot/ImmutableBytes.ts';

/**
 * The bytes a reading emits, which a read charges to its `ReadBudget` `bytes` limit: the
 * canonical size of a present property's value, plus the winner and sibling values of each
 * `RegisterPlurality` it carries. A presence answer about a node or an edge emits no value, and a
 * `LifecyclePlurality` names writers only, so neither costs bytes. A traversal is the exception: its
 * pager charges the canonical bytes of each edge reading (#1437). Inventory charges the complete admission envelope, including
 * occurrence and subject identifiers, ordering metadata and initial properties.
 */
export default function readingByteSize(reading: OpticAnswer): number {
  if (reading instanceof FoldReading) { return valueByteLength(reading.value); }
  if (reading instanceof EntityAdmission) {
    const { occurrence, representation, initialProperties, origin, ordering } = reading;
    return valueByteLength({ occurrence, representation, initialProperties, origin, ordering });
  }
  return reading.plurality.reduce((total, plurality) => total + pluralityByteLength(plurality), presentValueByteLength(reading));
}

function presentValueByteLength(reading: OpticAnswer): number {
  if (reading instanceof OpticContentReading) {
    return contentByteLength(reading);
  }
  if (!(reading instanceof OpticReading) || reading.key === null || !reading.present) {
    return 0;
  }
  return valueByteLength(reading.value);
}

function pluralityByteLength(plurality: Plurality): number {
  if (!(plurality instanceof RegisterPlurality)) {
    return 0;
  }
  return plurality.siblings.reduce((total, sibling) => total + valueByteLength(sibling.value), valueByteLength(plurality.winner.value));
}

function isOpticValueArray(value: OpticValue | null): value is readonly OpticValue[] {
  return Array.isArray(value);
}

export function valueByteLength(value: OpticValue | null): number {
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

function contentByteLength(reading: OpticContentReading): number {
  const content = reading.attachment;
  return content === null ? 0 : valueByteLength({ id: content.id, mime: content.mime, size: content.size });
}
