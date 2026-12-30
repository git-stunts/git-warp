/**
 * Constructor validation shared by cone record classes.
 *
 * Records are built by the fold from reducer state and by the store adapter
 * from decoded transport values; both paths must establish the same
 * invariants, so the checks live here once.
 *
 * @module domain/services/cone/ConeRecordValidation
 */

import { Dot } from '../../crdt/Dot.ts';
import { LWWRegister } from '../../crdt/LWW.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import { copyPropValue, isPropValue, type PropValue } from '../../types/PropValue.ts';
import { EventId } from '../../utils/EventId.ts';
import type LegacyEventId from '../../utils/LegacyEventId.ts';

/** Requires a non-empty identity string. */
export function requireIdentity(value: string, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ConeRecordError(`Cone record ${field} must be a non-empty string`, { context: { field } });
  }
  return value;
}

/** Requires a non-negative safe integer. */
export function requireCount(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ConeRecordError(`Cone record ${field} must be a non-negative safe integer`, { context: { field } });
  }
  return value;
}

/** Copies a set of encoded dots, requiring every member to decode. */
export function requireDots(dots: ReadonlySet<string>, field: string): ReadonlySet<string> {
  if (!(dots instanceof Set)) {
    throw new ConeRecordError(`Cone record ${field} must be a Set of encoded dots`, { context: { field } });
  }
  for (const dot of dots) {
    Dot.decode(dot);
  }
  return new Set(dots);
}

/** Copies a set of identities, requiring every member to be non-empty. */
export function requireIdentities(members: ReadonlySet<string>, field: string): ReadonlySet<string> {
  if (!(members instanceof Set)) {
    throw new ConeRecordError(`Cone record ${field} must be a Set`, { context: { field } });
  }
  for (const member of members) {
    requireIdentity(member, field);
  }
  return new Set(members);
}

/** Requires an admitted EventId or null. */
export function requireEventOrNull(event: EventId | null, field: string): EventId | null {
  if (event !== null && !(event instanceof EventId)) {
    throw new ConeRecordError(`Cone record ${field} must be an EventId or null`, { context: { field } });
  }
  return event;
}

/** The event of the clear that `register` holds; null when it holds a value or nothing. */
export function registerClearOf(register: LWWRegister<PropValue> | undefined): EventId | null {
  return register?.cleared === true ? requireAdmittedEvent(register.eventId, 'property register') : null;
}

/** Narrows a reducer lifecycle event to an admitted EventId; cone state never holds legacy events. */
export function requireAdmittedEvent(event: EventId | LegacyEventId | undefined, field: string): EventId | null {
  if (event === undefined) {
    return null;
  }
  if (!(event instanceof EventId)) {
    throw new ConeRecordError(`Cone ${field} must be an admitted EventId, not a legacy checkpoint event`, { context: { field } });
  }
  return event;
}

/**
 * Copies a property register map whose registers carry admitted EventIds.
 * Each copy keeps the previous-version link of its register (#1334).
 */
export function requireRegisters(
  registers: ReadonlyMap<string, LWWRegister<PropValue>>,
): ReadonlyMap<string, LWWRegister<PropValue>> {
  requireRegisterMap(registers);
  const entries = Array.from(registers);
  for (const [key, register] of entries) {
    requireIdentity(key, 'property key');
    if (!(register instanceof LWWRegister) || !(register.eventId instanceof EventId)) {
      throw new ConeRecordError('Cone record property registers must carry an EventId', { context: { key } });
    }
  }
  return new Map(entries.map(([key, register]) => {
    if (!isPropValue(register.value)) {
      throw new ConeRecordError('Cone record property registers must carry a property value', { context: { key } });
    }
    return [key, register.withValue(copyPropValue(register.value))];
  }));
}

/** Check native collection identity without widening its validated entry types. */
function requireRegisterMap(registers: ReadonlyMap<string, LWWRegister<PropValue>>): void {
  if (!(registers instanceof Map)) {
    throw new ConeRecordError('Cone record props must be a Map of registers');
  }
}
