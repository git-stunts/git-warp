import z from 'zod';
import LegacyEventId from '../../domain/utils/LegacyEventId.ts';
import { readCheckpointEventId } from '../../domain/services/state/CheckpointEventIdBoundary.ts';
import CborFullStateLifecycleDecoder from './CborFullStateLifecycleDecoder.ts';
import GraphReferenceCborCodec from './GraphReferenceCborCodec.ts';
import ReferenceState from '../../domain/graph/reference/ReferenceState.ts';
import ReferenceStateWireBoundary from '../../domain/graph/reference/ReferenceStateWireBoundary.ts';
import type { FullStateLifecycle } from '../../ports/FullStateLifecycleDecoderPort.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import { LWWRegister } from '../../domain/crdt/LWW.ts';
import { compareStrings } from '../../domain/utils/StringComparison.ts';
import VersionVector from '../../domain/crdt/VersionVector.ts';
import WarpError from '../../domain/errors/WarpError.ts';
import { createEmptyState } from '../../domain/services/JoinReducer.ts';
import WarpState, { type WarpStateFields } from '../../domain/services/state/WarpState.ts';
import { isPropValue, type PropValue } from '../../domain/types/PropValue.ts';
import { compareEventIds, type EventId } from '../../domain/utils/EventId.ts';
import { mergeNodeLifecycles } from '../../domain/services/state/NodeLifecycle.ts';
import {
  deserializeORSet,
  serializeORSet,
} from '../../domain/services/state/ORSetWireBoundary.ts';

/** Current full-state interpretation: immediate node-wide LWW property clears. */
const FULL_STATE_VERSION = 'full-v7';
/** Previous version, still read: it carries no node or remove events. */
const LEGACY_FULL_STATE_VERSION = 'full-v5';
/** full-v7 plus graph references (#819); written only when the state holds a reference. */
const REFERENCE_FULL_STATE_VERSION = 'full-v8';

type FullStateVersion = typeof FULL_STATE_VERSION | typeof LEGACY_FULL_STATE_VERSION | typeof REFERENCE_FULL_STATE_VERSION;

type EventWire = { lamport: number; writerId: string; patchSha: string; opIndex: number };

const OR_SET_WIRE = z.object({
  entries: z.array(z.tuple([z.string(), z.array(z.string())])).optional(),
  tombstones: z.array(z.string()).optional(),
});
const EDGE_BIRTH_WIRE = z.custom<object>(isPlainCheckpointEventRecord).pipe(z.object({
  writerId: z.string().optional(), lamport: z.number().optional(),
  patchSha: z.string().optional(), opIndex: z.number().optional(),
}));
type EdgeBirthWire = z.infer<typeof EDGE_BIRTH_WIRE>;
const FULL_STATE_ENVELOPE = z.object({
  version: z.string().optional(),
  nodeAlive: OR_SET_WIRE.optional(), edgeAlive: OR_SET_WIRE.optional(),
  prop: z.unknown().optional(),
  observedFrontier: z.record(z.string(), z.number()).optional(),
  edgeBirthEvent: z.unknown().optional(), edgeBirthLamport: z.unknown().optional(),
});
type DecodedFullState = z.infer<typeof FULL_STATE_ENVELOPE>;
const PROPERTY_ENTRY = z.tuple([z.string(), z.unknown()]);
const EDGE_BIRTH_ENTRY = z.tuple([z.string(), z.union([z.number(), EDGE_BIRTH_WIRE])]);

/** Check raw transport before Zod can strip native objects into empty records. */
function isPlainCheckpointEventRecord(value: unknown): value is object {
  if (typeof value !== 'object' || value === null) { return false; }
  const prototype = Reflect.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function decodeEnvelope(value: unknown): DecodedFullState {
  const parsed = FULL_STATE_ENVELOPE.safeParse(value);
  if (!parsed.success) {
    throw invalidCanonicalFullState();
  }
  return parsed.data;
}

export function encodeWarpFullState(state: WarpState, codec: CodecPort): Uint8Array {
  return encodeFullStateVersion(state, codec, state.references.isEmpty ? FULL_STATE_VERSION : REFERENCE_FULL_STATE_VERSION);
}

function encodeFullStateVersion(state: WarpState, codec: CodecPort, version: FullStateVersion): Uint8Array {
  const legacyFields = {
    nodeAlive: serializeORSet(state.nodeAlive),
    edgeAlive: serializeORSet(state.edgeAlive),
    prop: serializePropsArray(state.allPropEntries()),
    observedFrontier: VersionVector.serialize(state.observedFrontier),
    edgeBirthEvent: serializeEventArray(state.edgeBirthEvent),
  };
  if (version === LEGACY_FULL_STATE_VERSION) {
    return codec.encode({ version, ...legacyFields });
  }
  const references = version === REFERENCE_FULL_STATE_VERSION
    ? { references: ReferenceStateWireBoundary.wireOf(state.references, new GraphReferenceCborCodec(codec)) }
    : {};
  return codec.encode({
    version,
    ...legacyFields,
    ...references,
    nodeBirthEvent: serializeEventArray(state.nodeBirthEvent),
    nodeClearEvent: serializeEventArray(state.nodeClearEvent),
    nodePendingRemoveEvents: serializeEventListArray(state.nodePendingRemoveEvents),
    edgeRemoveEvent: serializeEventArray(state.edgeRemoveEvent),
  });
}

export function decodeWarpFullState(buffer: Uint8Array | null | undefined, codec: CodecPort): WarpState {
  if (buffer === null || buffer === undefined) {
    return createEmptyState();
  }
  const obj = decodeFullStatePayload(buffer, codec);
  if (obj === null) {
    return createEmptyState();
  }
  assertSupportedFullStateVersion(obj.version);
  const lifecycle = hasLifecycleRecords(obj.version) ? new CborFullStateLifecycleDecoder(codec).decode(buffer) : null;
  return hydrateWarpState(obj, lifecycle);
}

/** full-v7 and full-v8 carry node lifecycle records and edge removes; full-v5 and an unversioned state do not. */
function hasLifecycleRecords(version: string | undefined): boolean {
  return version === FULL_STATE_VERSION || version === REFERENCE_FULL_STATE_VERSION;
}

/**
 * Decode only a canonical full-state envelope: the current version as
 * encodeWarpFullState writes it, or a full-v5 envelope as the previous
 * encoder wrote it. Either must re-encode to the same bytes.
 */
export function decodeCanonicalWarpFullState(buffer: Uint8Array, codec: CodecPort): WarpState {
  const decoded = decodeEnvelope(codec.decode(buffer));
  if (!isCanonicalVersion(decoded.version)) {
    throw invalidCanonicalFullState();
  }
  const lifecycle = canonicalLifecycle(buffer, codec, decoded.version);
  const state = hydrateWarpState(decoded, lifecycle);
  if (!equalBytes(buffer, encodeFullStateVersion(state, codec, decoded.version))) {
    throw invalidCanonicalFullState();
  }
  return state;
}

function canonicalLifecycle(
  buffer: Uint8Array, codec: CodecPort, version: FullStateVersion,
): FullStateLifecycle | null {
  let lifecycle: FullStateLifecycle | null = null;
  if (version !== LEGACY_FULL_STATE_VERSION) {
    try {
      lifecycle = new CborFullStateLifecycleDecoder(codec).decode(buffer);
    } catch (error) {
      if (error instanceof WarpError && error.code === 'E_INVALID_FULL_STATE_LIFECYCLE') {
        throw invalidCanonicalFullState();
      }
      throw error;
    }
  }
  return lifecycle;
}

function isCanonicalVersion(version: unknown): version is FullStateVersion {
  return version === FULL_STATE_VERSION || version === LEGACY_FULL_STATE_VERSION || version === REFERENCE_FULL_STATE_VERSION;
}

function decodeFullStatePayload(buffer: Uint8Array, codec: CodecPort): DecodedFullState | null {
  const obj = codec.decode(buffer);
  return obj === null || obj === undefined ? null : decodeEnvelope(obj);
}

function assertSupportedFullStateVersion(version: string | undefined): void {
  if (version === undefined || isCanonicalVersion(version)) {
    return;
  }
  throw new WarpError(
    `Unsupported full state version: expected '${LEGACY_FULL_STATE_VERSION}', '${FULL_STATE_VERSION}' or '${REFERENCE_FULL_STATE_VERSION}', got '${JSON.stringify(version)}'`,
    'E_UNSUPPORTED_VERSION',
  );
}

function hydrateWarpState(obj: DecodedFullState, lifecycle: FullStateLifecycle | null): WarpState {
  const legacyFields = hydrateLegacyFields(obj);
  if (lifecycle === null) {
    // A state without lifecycle records predates graph references (#819).
    return new WarpState({ ...legacyFields, references: ReferenceState.empty() });
  }
  return new WarpState({
    ...legacyFields,
    ...mergeNodeLifecycles({}, lifecycle),
    edgeRemoveEvent: lifecycle.edgeRemoveEvent,
    references: lifecycleReferences(obj.version, lifecycle),
  });
}

/** A full-v8 state must carry its references, and no other version may: neither is read as empty or dropped. */
function lifecycleReferences(version: string | undefined, lifecycle: FullStateLifecycle): ReferenceState {
  if (version !== REFERENCE_FULL_STATE_VERSION) {
    if (lifecycle.references !== undefined) { throw invalidCanonicalFullState(); }
    return ReferenceState.empty();
  }
  if (lifecycle.references === undefined) {
    throw new WarpError(`A ${REFERENCE_FULL_STATE_VERSION} state requires its references field`, 'E_FULL_STATE_REFERENCES_MISSING');
  }
  return lifecycle.references;
}

/** The fields every full-state version carries; each caller decides the graph references. */
function hydrateLegacyFields(obj: DecodedFullState): Omit<WarpStateFields, 'references'> {
  return {
    nodeAlive: decodeAliveSet(obj.nodeAlive),
    edgeAlive: decodeAliveSet(obj.edgeAlive),
    prop: deserializeProps(obj.prop ?? [], obj.version),
    observedFrontier: VersionVector.from(obj.observedFrontier ?? {}),
    edgeBirthEvent: deserializeEdgeBirthEvent(obj),
  };
}

function decodeAliveSet(wire: z.infer<typeof OR_SET_WIRE> | undefined) {
  return deserializeORSet({ entries: wire?.entries ?? [], tombstones: wire?.tombstones ?? [] });
}

function serializePropsArray(propEntries: Iterable<readonly [string, LWWRegister<PropValue>]>): Array<[string, unknown]> {
  const arr: Array<[string, unknown]> = [];
  for (const [key, register] of propEntries) {
    arr.push([key, serializeLWWRegister(register)]);
  }
  arr.sort(compareWireKeys);
  return arr;
}

function eventWire(eventId: EventId | LegacyEventId): EventWire {
  return {
    lamport: eventId.lamport,
    writerId: eventId.writerId,
    patchSha: eventId.patchSha,
    opIndex: eventId.opIndex,
  };
}

function compareWireKeys<T>(left: readonly [string, T], right: readonly [string, T]): number {
  return compareStrings(left[0], right[0]);
}

function serializeEventArray(events: ReadonlyMap<string, EventId | LegacyEventId>): Array<[string, EventWire]> {
  const result: Array<[string, EventWire]> = [];
  for (const [key, eventId] of events) {
    result.push([key, eventWire(eventId)]);
  }
  return result.sort(compareWireKeys);
}

function serializeEventListArray(events: ReadonlyMap<string, readonly EventId[]>): Array<[string, EventWire[]]> {
  const result: Array<[string, EventWire[]]> = [];
  for (const [key, eventIds] of events) {
    result.push([key, [...eventIds].sort(compareEventIds).map(eventWire)]);
  }
  return result.sort(compareWireKeys);
}

function deserializeProps(propArray: unknown, format: string | undefined): Map<string, LWWRegister<PropValue>> {
  const prop = new Map<string, LWWRegister<PropValue>>();
  if (!Array.isArray(propArray)) {
    return prop;
  }
  for (const entry of propArray) {
    const parsed = PROPERTY_ENTRY.safeParse(entry);
    if (!parsed.success) {
      throw invalidCanonicalFullState();
    }
    const [key, registerObj] = parsed.data;
    const register = deserializeLWWRegister(registerObj, format);
    if (register !== null) {
      prop.set(key, register);
    }
  }
  return prop;
}

function deserializeEdgeBirthEvent(obj: DecodedFullState): Map<string, EventId | LegacyEventId> {
  const result = new Map<string, EventId | LegacyEventId>();
  const birthData = edgeBirthData(obj);
  if (!Array.isArray(birthData)) {
    return result;
  }
  for (const entry of birthData) {
    const parsed = EDGE_BIRTH_ENTRY.safeParse(entry);
    if (!parsed.success) {
      throw invalidCanonicalFullState();
    }
    const [key, val] = parsed.data;
    result.set(key, deserializeEdgeBirthValue(val, obj.version));
  }
  return result;
}

function edgeBirthData(obj: DecodedFullState): unknown {
  return obj.edgeBirthEvent ?? obj.edgeBirthLamport;
}

function deserializeEdgeBirthValue(value: EdgeBirthWire | number, format: string | undefined): EventId | LegacyEventId {
  if (typeof value === 'number') {
    if (format === FULL_STATE_VERSION || format === REFERENCE_FULL_STATE_VERSION) { throw invalidCanonicalFullState(); }
    return new LegacyEventId(value);
  }
  return readCheckpointEventId(value, format);
}

function serializeLWWRegister(
  register: LWWRegister<PropValue>,
): { eventId: { lamport: number; opIndex: number; patchSha: string; writerId: string }; value: PropValue; cleared?: true } {
  const eventId = {
    lamport: register.eventId.lamport,
    opIndex: register.eventId.opIndex,
    patchSha: register.eventId.patchSha,
    writerId: register.eventId.writerId,
  };
  if (register.cleared) {
    return { eventId, value: null, cleared: true };
  }
  return { eventId, value: register.value };
}

function deserializeLWWRegister(obj: unknown, format: string | undefined): LWWRegister<PropValue> | null {
  if (obj === null || obj === undefined) { return null; }
  if (typeof obj !== 'object') { throw invalidCanonicalFullState(); }
  const eventId = eventIdFromUnknown('eventId' in obj ? obj.eventId : undefined, format);
  return buildDeserializedRegister(obj, eventId, propertyValue(obj));
}

function buildDeserializedRegister(
  obj: object,
  eventId: EventId | LegacyEventId,
  value: PropValue,
): LWWRegister<PropValue> {
  if (!('cleared' in obj) || obj.cleared === undefined) {
    return new LWWRegister(eventId, value);
  }
  if (obj.cleared !== true || value !== null) {
    throw invalidCanonicalFullState();
  }
  return LWWRegister.clear<PropValue>(eventId);
}

function propertyValue(obj: object): PropValue {
  if (!('value' in obj) || !isPropValue(obj.value)) {
    throw invalidCanonicalFullState();
  }
  return obj.value;
}

function eventIdFromUnknown(value: unknown, format: string | undefined): EventId | LegacyEventId {
  if (value === null || value === undefined) { return readCheckpointEventId(value, format); }
  const parsed = EDGE_BIRTH_WIRE.safeParse(value);
  if (!parsed.success) { throw invalidCanonicalFullState(); }
  return readCheckpointEventId(parsed.data, format);
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) {
    return false;
  }
  return left.every((value, index) => value === right[index]);
}

function invalidCanonicalFullState(): WarpError {
  return new WarpError('Full state payload is not canonical', 'E_FULL_STATE_INVALID');
}
