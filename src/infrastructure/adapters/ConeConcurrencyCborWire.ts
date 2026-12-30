import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import ConeConcurrency, { type ConeConcurrencySets } from '../../domain/services/cone/ConeConcurrency.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import ConeConcurrentSet, { type ConeConcurrentMember } from '../../domain/services/cone/ConeConcurrentSet.ts';
import ConeConcurrentValue from '../../domain/services/cone/ConeConcurrentValue.ts';
import type { ConeEvictedMember } from '../../domain/services/cone/ConeEvictedMember.ts';
import ConeEvictedValue from '../../domain/services/cone/ConeEvictedValue.ts';
import ConeLifecycleEvent from '../../domain/services/cone/ConeLifecycleEvent.ts';
import ConeOverruledClears from '../../domain/services/cone/ConeOverruledClears.ts';
import { isPropValue } from '../../domain/types/PropValue.ts';
import { EventId } from '../../domain/utils/EventId.ts';
import { requireIdentity } from '../../domain/services/cone/ConeRecordValidation.ts';
import { compareStrings } from '../../domain/utils/StringComparison.ts';
import StoredConePart from './StoredConePart.ts';

const REFUSAL = 'Stored cone record has malformed concurrency';
const STORED = new StoredConePart(REFUSAL);

type EventWire = [number, string, string, number];
type ClocksWire = Array<[string, number]>;

/**
 * CBOR wire form of cone record concurrency (#1039). A record with no
 * retained concurrency encodes no field, so its bytes are unchanged. A record
 * with some encodes its hint (`k`: register keys that can hold a race, `l`:
 * whether the lifecycle can) beside the sets, which are nested as one byte
 * string (`b`): reading the record decodes the hint only, and the sets are
 * decoded when a fold, a write check or a raced Reading needs them. Sets
 * encode members newest first and clocks in writer order, so equal sets
 * always yield equal bytes. The overruled clears (`c`, #1669) are a field of
 * the sets only when a register has one: per register key its events, or null
 * when they passed their limit.
 */
export function encodeConcurrency(concurrency: ConeConcurrency, codec: CodecPort): { readonly conc?: object } {
  if (concurrency.isEmpty()) {
    return {};
  }
  const hint = concurrency.hint();
  const sets = {
    r: [...concurrency.registers].map(([key, set]) => [key, encodeSet(set, (member) => member.value)]),
    l: encodeSet(concurrency.lifecycle, (member) => member.role),
    ...encodeOverruledClears(concurrency.allOverruledClears),
  };
  return { conc: { k: [...hint.racedKeys], l: hint.lifecycleRaced, b: codec.encode(sets) } };
}

/** The stored concurrency of a record, its sets deferred until first use. */
export function decodeConcurrency(wire: unknown, codec: CodecPort): ConeConcurrency {
  if (wire === undefined) {
    return ConeConcurrency.empty();
  }
  const fields = requireRecord(wire);
  const bytes = fields['b'];
  if (!(bytes instanceof Uint8Array)) {
    throw corrupt();
  }
  return new ConeConcurrency({
    hint: { racedKeys: requireArray(fields['k']).map(requireString), lifecycleRaced: requireBoolean(fields['l']) },
    load: () => loadSets(bytes, codec),
  });
}

/**
 * Loads the deferred sets. This runs after the record store has decoded the record, so it names the
 * damage itself: sets that do not decode, or that hold a value no event can have, are a corrupt cone
 * record, not corrupt patch history (#1111). A defect in that check stays a defect.
 */
function loadSets(bytes: Uint8Array, codec: CodecPort): ConeConcurrencySets {
  const wire = STORED.decoded(codec, bytes);
  return STORED.built(() => decodeSets(wire));
}

/** Decodes stored sets, validating by hand. */
function decodeSets(wire: unknown): ConeConcurrencySets {
  const fields = requireRecord(wire);
  const registers = new Map(requireArray(fields['r']).map((entry) => {
    const [key, set] = requireTuple(entry, 2);
    return [requireIdentity(requireString(key), 'register key'), decodeSet(set, valueMember, valueEviction)];
  }));
  return { registers, lifecycle: decodeSet(fields['l'], lifecycleMember, lifecycleMember), overruledClears: decodeOverruledClears(fields['c']) };
}

function encodeOverruledClears(clears: ReadonlyMap<string, ConeOverruledClears>): { readonly c?: object } {
  return clears.size === 0 ? {} : {
    c: [...clears].map(([key, held]) => [key, held.limitPassed ? null : held.events.map(encodeEvent)]),
  };
}

function decodeOverruledClears(wire: unknown): Map<string, ConeOverruledClears> {
  return new Map(wire === undefined ? [] : requireArray(wire).map((entry) => {
    const [key, events] = requireTuple(entry, 2);
    return [requireIdentity(requireString(key), 'register key'), decodeClearsOf(events)];
  }));
}

function decodeClearsOf(wire: unknown): ConeOverruledClears {
  const clears = new ConeOverruledClears(wire === null ? null : requireArray(wire).map(decodeEvent));
  if (clears.isEmpty()) {
    throw corrupt();
  }
  return clears;
}

function valueMember(event: EventId, causal: boolean, value: unknown): ConeConcurrentValue {
  return new ConeConcurrentValue({ event, value: requireValue(value), causal });
}

function lifecycleMember(event: EventId, causal: boolean, role: unknown): ConeLifecycleEvent {
  return new ConeLifecycleEvent({ event, role: requireRole(role), causal });
}

function valueEviction(event: EventId, causal: boolean, role: unknown): ConeEvictedValue {
  if (role !== null) {
    throw corrupt();
  }
  return new ConeEvictedValue({ event, causal });
}

function decodeSet<T extends ConeConcurrentMember>(
  wire: unknown,
  member: (event: EventId, causal: boolean, payload: unknown) => T,
  eviction: (event: EventId, causal: boolean, role: unknown) => ConeEvictedMember,
): ConeConcurrentSet<T> {
  const fields = requireRecord(wire);
  return new ConeConcurrentSet<T>({
    members: requireArray(fields['m']).map((entry) => {
      const [event, causal, raw] = requireTuple(entry, 3);
      return member(decodeEvent(event), requireBoolean(causal), raw);
    }),
    observed: decodeClocks(fields['o']),
    evicted: decodeEvictions(fields['x'], eviction),
  });
}

function decodeEvictions(
  wire: unknown,
  eviction: (event: EventId, causal: boolean, role: unknown) => ConeEvictedMember,
): Map<string, ConeEvictedMember> {
  return new Map(requireArray(wire).map((entry) => {
    const [rawEvent, rawCausal, role] = requireTuple(entry, 3);
    const event = decodeEvent(rawEvent);
    const causal = requireBoolean(rawCausal);
    const evidence = eviction(event, causal, role);
    return [event.writerId, evidence];
  }));
}

function decodeClocks(wire: unknown): Map<string, number> {
  return new Map(requireArray(wire).map((entry) => {
    const [writer, lamport] = requireTuple(entry, 2);
    return [requireString(writer), requireNumber(lamport)];
  }));
}

function decodeEvent(wire: unknown): EventId {
  const [lamport, writer, sha, opIndex] = requireTuple(wire, 4);
  return new EventId(requireNumber(lamport), requireString(writer), requireString(sha), requireNumber(opIndex));
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw corrupt();
  }
  return Object.fromEntries(Object.entries(value));
}

function requireArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw corrupt();
  }
  return Array.from(value);
}

function requireTuple(value: unknown, length: number): unknown[] {
  const tuple = requireArray(value);
  if (tuple.length !== length) {
    throw corrupt();
  }
  return tuple;
}

function requireString(value: unknown): string {
  if (typeof value !== 'string') {
    throw corrupt();
  }
  return value;
}

function requireNumber(value: unknown): number {
  if (typeof value !== 'number') {
    throw corrupt();
  }
  return value;
}

function requireBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw corrupt();
  }
  return value;
}

function requireRole(value: unknown): ConeLifecycleEvent['role'] {
  if (value !== 'remove' && value !== 'edit') {
    throw corrupt();
  }
  return value;
}

function corrupt(): ConeRecordError {
  return new ConeRecordError(REFUSAL, { code: 'E_CONE_RECORD_CORRUPT' });
}

function encodeSet<T extends ConeConcurrentMember>(set: ConeConcurrentSet<T>, payload: (member: T) => object | string | number | boolean | null): object {
  return {
    m: set.members.map((member) => [encodeEvent(member.event), member.causal, payload(member)]),
    o: sortedClocks(set.observed),
    x: [...set.evicted].sort(([left], [right]) => compareStrings(left, right))
      .map(([, evidence]) => [encodeEvent(evidence.event), evidence.causal, evidence instanceof ConeLifecycleEvent ? evidence.role : null]),
  };
}

function sortedClocks(clocks: ReadonlyMap<string, number>): ClocksWire {
  return [...clocks].sort(([left], [right]) => compareStrings(left, right));
}

function encodeEvent(event: EventId): EventWire {
  return [event.lamport, event.writerId, event.patchSha, event.opIndex];
}

function requireValue<T>(value: T): T & ConeConcurrentValue['value'] {
  if (!isPropValue(value)) {
    throw new ConeRecordError('Stored cone record has a concurrent value of an unsupported type', { code: 'E_CONE_RECORD_CORRUPT' });
  }
  return value;
}
