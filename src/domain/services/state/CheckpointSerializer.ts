/**
 * Checkpoint serialization for the current WARP state
 *
 * Provides full state serialization including ORSet internals (entries + tombstones).
 * This is the AUTHORITATIVE checkpoint format for current state.
 *
 * Key differences from StateSerializer:
 * - StateSerializer serializes the VISIBLE PROJECTION (for hashing)
 * - CheckpointSerializer serializes the FULL INTERNAL STATE (for resume)
 *
 * @module CheckpointSerializer
 * @see WARP Spec Section 10 (Checkpoints)
 */

import CrdtError from '../../errors/CrdtError.ts';
import LegacyEventId from '../../utils/LegacyEventId.ts';
import { readCheckpointEventId, type CheckpointEventIdWire } from './CheckpointEventIdBoundary.ts';
import type ORSet from '../../crdt/ORSet.ts';
import VersionVector from '../../crdt/VersionVector.ts';
import { decodeDot } from '../../crdt/Dot.ts';
import { requireCodec } from '../codec/CodecRequirement.ts';
import type { WarpState as WarpStateType } from '../JoinReducer.ts';
import WarpState from './WarpState.ts';
import ReferenceState from '../../graph/reference/ReferenceState.ts';
import ReferenceStateWireBoundary from '../../graph/reference/ReferenceStateWireBoundary.ts';
import SchemaUnsupportedError from '../../errors/SchemaUnsupportedError.ts';
import WarpError from '../../errors/WarpError.ts';
import type CodecPort from '../../../ports/CodecPort.ts';
import type GraphReferenceCodecPort from '../../../ports/GraphReferenceCodecPort.ts';
import type FullStateLifecycleDecoderPort from '../../../ports/FullStateLifecycleDecoderPort.ts';
import { LWWRegister } from '../../crdt/LWW.ts';
import { compareEventIds, type EventId } from '../../utils/EventId.ts';
import { mergeNodeLifecycles } from './NodeLifecycle.ts';
import { isPropValue, type PropValue } from '../../types/PropValue.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import {
  deserializeORSet,
  serializeORSet,
  type ORSetWire,
} from './ORSetWireBoundary.ts';

type SerializedLWWRegister = {
  eventId?: CheckpointEventIdWire | null;
  value: PropValue;
  cleared?: boolean;
};

// ============================================================================
// Full State Serialization (for Checkpoints)
// ============================================================================

/** Current full-state interpretation: immediate node-wide LWW property clears. */
const FULL_STATE_VERSION = 'full-v7';
/**
 * full-v7 plus graph references (#819). Written only when the state holds a
 * reference, so a state without one keeps its full-v7 bytes. Older readers
 * refuse this version instead of dropping the references.
 */
const REFERENCE_FULL_STATE_VERSION = 'full-v8';
/** Previous version, still read: it carries no node or remove events. */
const LEGACY_FULL_STATE_VERSION = 'full-v5';
const READ_VERSIONS: ReadonlySet<string> = new Set([LEGACY_FULL_STATE_VERSION, FULL_STATE_VERSION, REFERENCE_FULL_STATE_VERSION]);

/**
 * Serializes full state including ORSet internals (entries + tombstones).
 * This is the AUTHORITATIVE checkpoint format.
 */
export function serializeFullState(
  state: WarpStateType,
  { codec, referenceCodec }: { codec?: CodecPort; referenceCodec?: GraphReferenceCodecPort } = {},
): Uint8Array {
  const c = requireCodec(codec, 'serializeFullState');
  const references = state.references.isEmpty ? {} : { references: ReferenceStateWireBoundary.wireOf(state.references, requireReferenceCodec(referenceCodec)) };
  return c.encode({
    ...references,
    version: state.references.isEmpty ? FULL_STATE_VERSION : REFERENCE_FULL_STATE_VERSION,
    nodeAlive: serializeORSet(state.nodeAlive),
    edgeAlive: serializeORSet(state.edgeAlive),
    prop: serializePropsArray(WarpState.allPropEntriesFromState(state)),
    observedFrontier: VersionVector.serialize(state.observedFrontier),
    edgeBirthEvent: serializeEventArray(state.edgeBirthEvent),
    nodeBirthEvent: serializeEventArray(state.nodeBirthEvent),
    nodeClearEvent: serializeEventArray(state.nodeClearEvent),
    nodePendingRemoveEvents: serializeEventListArray(state.nodePendingRemoveEvents),
    edgeRemoveEvent: serializeEventArray(state.edgeRemoveEvent),
  });
}

type SerializedEvent = { lamport: number; writerId: string; patchSha: string; opIndex: number };

function serializeEvent(eventId: EventId | LegacyEventId): SerializedEvent {
  return { lamport: eventId.lamport, writerId: eventId.writerId, patchSha: eventId.patchSha, opIndex: eventId.opIndex };
}

function serializeEventListArray(
  events: ReadonlyMap<string, readonly EventId[]>,
): Array<[string, SerializedEvent[]]> {
  const result: Array<[string, SerializedEvent[]]> = [];
  for (const [key, eventIds] of events) {
    result.push([key, [...eventIds].sort(compareEventIds).map(serializeEvent)]);
  }
  result.sort((left, right) => compareStrings(left[0], right[0]));
  return result;
}

function serializePropsArray(propEntries: Iterable<readonly [string, LWWRegister<PropValue>]>): Array<[string, SerializedLWWRegister]> {
  const propArray: Array<[string, SerializedLWWRegister]> = [];
  for (const [key, register] of propEntries) {
    propArray.push([key, serializeLWWRegister(register)]);
  }
  propArray.sort((left, right) => compareStrings(left[0], right[0]));
  return propArray;
}

function serializeEventArray(
  events: ReadonlyMap<string, EventId | LegacyEventId>,
): Array<[string, SerializedEvent]> {
  const result: Array<[string, SerializedEvent]> = [];
  for (const [key, eventId] of events) {
    result.push([key, serializeEvent(eventId)]);
  }
  result.sort((left, right) => compareStrings(left[0], right[0]));
  return result;
}

/**
 * Deserializes full state. Used for resume.
 *
 * A full-v7 state's node lifecycle records and edge removes are decoded by
 * the injected `lifecycle` decoder, which owns their wire form.
 */
export function deserializeFullState(
  buffer: Uint8Array,
  { codec: codecOpt, lifecycle }: { codec?: CodecPort; lifecycle?: FullStateLifecycleDecoderPort } = {},
): WarpStateType {
  if (buffer === null || buffer === undefined) {
    throw new WarpError(
      'Checkpoint state buffer is missing',
      'E_CHECKPOINT_STATE_BUFFER_MISSING',
    );
  }
  const codec = requireCodec(codecOpt, 'deserializeFullState');
  const obj = codec.decode<DeserializedFullState | null | undefined>(buffer);
  if (obj === null || obj === undefined) {
    throw new WarpError(
      'Checkpoint state payload is missing',
      'E_CHECKPOINT_STATE_PAYLOAD_MISSING',
    );
  }
  if (obj.version !== undefined && !READ_VERSIONS.has(obj.version)) {
    throw new SchemaUnsupportedError(
      `Unsupported full state version: expected one of ${[...READ_VERSIONS].join(', ')}, got '${obj.version}'`,
      { context: { version: obj.version } },
    );
  }
  const legacyFields = {
    nodeAlive: deserializeORSet(obj.nodeAlive ?? {}),
    edgeAlive: deserializeORSet(obj.edgeAlive ?? {}),
    prop: deserializeProps(obj.prop ?? [], obj.version),
    observedFrontier: VersionVector.from(obj.observedFrontier ?? {}),
    edgeBirthEvent: deserializeEdgeBirthEvent(obj),
  };
  if (obj.version !== FULL_STATE_VERSION && obj.version !== REFERENCE_FULL_STATE_VERSION) {
    // full-v5 predates graph references (#819).
    return new WarpState({ ...legacyFields, references: ReferenceState.empty() });
  }
  const records = requireLifecycleDecoder(lifecycle).decode(buffer);
  return new WarpState({
    ...legacyFields,
    ...mergeNodeLifecycles({}, records),
    edgeRemoveEvent: records.edgeRemoveEvent,
    references: obj.version === REFERENCE_FULL_STATE_VERSION ? requireReferences(records.references) : ReferenceState.empty(),
  });
}

/** A state with references needs the graph-reference codec, which stores each reference as canonical bytes (#819). */
function requireReferenceCodec(codec: GraphReferenceCodecPort | undefined): GraphReferenceCodecPort {
  if (codec === undefined) {
    throw new WarpError(`A ${REFERENCE_FULL_STATE_VERSION} state requires a graph-reference codec`, 'E_FULL_STATE_REFERENCE_CODEC_MISSING');
  }
  return codec;
}

/** A full-v8 state must carry its references; a missing field is refused, never read as empty. */
function requireReferences(references: ReferenceState | undefined): ReferenceState {
  if (references === undefined) {
    throw new WarpError(`A ${REFERENCE_FULL_STATE_VERSION} state requires its references field`, 'E_FULL_STATE_REFERENCES_MISSING');
  }
  return references;
}

function requireLifecycleDecoder(
  lifecycle: FullStateLifecycleDecoderPort | undefined,
): FullStateLifecycleDecoderPort {
  if (lifecycle === undefined) {
    throw new WarpError(
      `deserializeFullState requires an injected lifecycle decoder for ${FULL_STATE_VERSION}`,
      'E_FULL_STATE_LIFECYCLE_DECODER_REQUIRED',
    );
  }
  return lifecycle;
}

type DeserializedFullState = {
  version?: string;
  nodeAlive?: ORSetWire;
  edgeAlive?: ORSetWire;
  prop?: Array<[string, SerializedLWWRegister | null]>;
  observedFrontier?: { [x: string]: number };
  edgeBirthEvent?: Array<[string, CheckpointEventIdWire | number]>;
  edgeBirthLamport?: Array<[string, number]>;
};

export type CheckpointStateEnvelopeBuffers = {
  nodeAlive: Uint8Array;
  edgeAlive: Uint8Array;
  prop: Uint8Array;
  observedFrontier: Uint8Array;
  edgeBirthEvent: Uint8Array;
};

export function serializeCheckpointStateEnvelope(
  state: WarpStateType,
  { codec }: { codec?: CodecPort } = {},
): CheckpointStateEnvelopeBuffers {
  const c = requireCodec(codec, 'serializeCheckpointStateEnvelope');
  return {
    nodeAlive: c.encode(serializeORSet(state.nodeAlive)),
    edgeAlive: c.encode(serializeORSet(state.edgeAlive)),
    prop: c.encode(serializePropsArray(WarpState.allPropEntriesFromState(state))),
    observedFrontier: c.encode(VersionVector.serialize(state.observedFrontier)),
    edgeBirthEvent: c.encode(serializeEventArray(state.edgeBirthEvent)),
  };
}

export function deserializeCheckpointStateEnvelope(
  buffers: CheckpointStateEnvelopeBuffers,
  { codec }: { codec?: CodecPort } = {},
): WarpState {
  const c = requireCodec(codec, 'deserializeCheckpointStateEnvelope');
  const emptyORSet = { entries: [], tombstones: [] };
  return new WarpState({
    nodeAlive: deserializeORSet(decodeEnvelopeBlob(c, buffers.nodeAlive, emptyORSet)),
    edgeAlive: deserializeORSet(decodeEnvelopeBlob(c, buffers.edgeAlive, emptyORSet)),
    prop: deserializeProps(decodeEnvelopeBlob(c, buffers.prop, []), FULL_STATE_VERSION),
    observedFrontier: VersionVector.from(decodeEnvelopeBlob(c, buffers.observedFrontier, {})),
    edgeBirthEvent: deserializeCurrentEdgeBirthEvent(
      decodeEnvelopeBlob<CurrentEdgeBirthEventWire>(c, buffers.edgeBirthEvent, []),
    ),
    // The checkpoint state envelope has no references blob; it predates graph references (#819).
    references: ReferenceState.empty(),
  });
}

function decodeEnvelopeBlob<TDecoded>(
  codec: CodecPort,
  buffer: Uint8Array,
  fallback: TDecoded,
): TDecoded {
  if (buffer.byteLength === 0) {
    return fallback;
  }
  return codec.decode<TDecoded>(buffer);
}

// ============================================================================
// AppliedVV Computation and Serialization
// ============================================================================

/**
 * Computes appliedVV by scanning all dots in state.
 * Walks `nodeAlive` and `edgeAlive` via the ORSet's entryDotsIter.
 * Returns Map<writerId, maxCounter>.
 *
 * CRITICAL: This scans ALL entry dots, including tombstoned ones.
 * The appliedVV represents what operations have been applied, not what is visible.
 */
export function computeAppliedVV(state: WarpStateType): VersionVector {
  const vv = VersionVector.empty();

  function scanORSet(orset: ORSet): void {
    for (const encodedDot of orset.entryDotsIter()) {
      const dot = decodeDot(encodedDot);
      const current = vv.get(dot.writerId) ?? 0;
      if (dot.counter > current) {
        vv.set(dot.writerId, dot.counter);
      }
    }
  }

  scanORSet(state.nodeAlive);
  scanORSet(state.edgeAlive);

  return vv;
}

/**
 * Serializes appliedVV to CBOR format.
 */
export function serializeAppliedVV(
  vv: VersionVector,
  { codec }: { codec?: CodecPort } = {},
): Uint8Array {
  const c = requireCodec(codec, 'serializeAppliedVV');
  const obj = VersionVector.serialize(vv);
  return c.encode(obj);
}

/**
 * Deserializes appliedVV from CBOR format.
 */
export function deserializeAppliedVV(
  buffer: Uint8Array,
  { codec }: { codec?: CodecPort } = {},
): VersionVector {
  const c = requireCodec(codec, 'deserializeAppliedVV');
  const obj = c.decode<Record<string, number>>(buffer);
  return VersionVector.from(obj);
}

function deserializeProps(propArray: Array<[string, SerializedLWWRegister | null]>, format: string | undefined): Map<string, LWWRegister<PropValue>> {
  const prop = new Map<string, LWWRegister<PropValue>>();
  if (!Array.isArray(propArray)) { return prop; }
  for (const [key, registerObj] of propArray) {
    const register = deserializeLWWRegister(registerObj, format);
    if (register !== null) {
      prop.set(key, register);
    }
  }
  return prop;
}

function deserializeEdgeBirthEvent(obj: DeserializedFullState): Map<string, EventId | LegacyEventId> {
  const edgeBirthEvent = new Map<string, EventId | LegacyEventId>();
  const birthData = obj.edgeBirthEvent ?? obj.edgeBirthLamport;
  if (!Array.isArray(birthData)) { return edgeBirthEvent; }
  for (const [key, val] of birthData) {
    edgeBirthEvent.set(key, deserializeSingleBirthEvent(val, obj.version));
  }
  return edgeBirthEvent;
}

type CurrentEdgeBirthEventPayload = {
  lamport: number;
  writerId: string;
  patchSha: string;
  opIndex: number;
};

type CurrentEdgeBirthEventWire = Array<[string, CurrentEdgeBirthEventPayload]>;
const UNIDENTIFIED_EDGE_BIRTH_KEY = '<unidentified>';

function deserializeCurrentEdgeBirthEvent(value: CurrentEdgeBirthEventWire): Map<string, EventId | LegacyEventId> {
  if (!Array.isArray(value)) {
    throw invalidCurrentEdgeBirthEvent(UNIDENTIFIED_EDGE_BIRTH_KEY);
  }
  const edgeBirthEvent = new Map<string, EventId | LegacyEventId>();
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      throw invalidCurrentEdgeBirthEvent(UNIDENTIFIED_EDGE_BIRTH_KEY);
    }
    const [key, payload] = entry;
    if (typeof key !== 'string' || !isCurrentEdgeBirthEventPayload(payload)) {
      throw invalidCurrentEdgeBirthEvent(
        typeof key === 'string' ? key : UNIDENTIFIED_EDGE_BIRTH_KEY,
      );
    }
    try {
      edgeBirthEvent.set(
        key,
        readCheckpointEventId(payload, FULL_STATE_VERSION),
      );
    } catch {
      throw invalidCurrentEdgeBirthEvent(key);
    }
  }
  return edgeBirthEvent;
}

function isCurrentEdgeBirthEventPayload(
  value: CurrentEdgeBirthEventPayload | null | undefined,
): value is CurrentEdgeBirthEventPayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  return typeof value.lamport === 'number'
    && typeof value.writerId === 'string'
    && typeof value.patchSha === 'string'
    && typeof value.opIndex === 'number';
}

function invalidCurrentEdgeBirthEvent(key: string): WarpError {
  return new WarpError(
    `Checkpoint edgeBirthEvent payload is invalid for ${key}`,
    'E_INVALID_CHECKPOINT_EDGE_BIRTH_EVENT',
  );
}

function deserializeSingleBirthEvent(val: CheckpointEventIdWire | number, format: string | undefined): EventId | LegacyEventId {
  if (typeof val === 'number') {
    if (format === FULL_STATE_VERSION) { throw invalidCurrentEdgeBirthEvent(UNIDENTIFIED_EDGE_BIRTH_KEY); }
    return new LegacyEventId(val);
  }
  return readCheckpointEventId(val, format);
}

function serializeLWWRegister(register: LWWRegister<PropValue>): SerializedLWWRegister {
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

function deserializeLWWRegister(obj: SerializedLWWRegister | null, format: string | undefined): LWWRegister<PropValue> | null {
  if (obj === null || obj === undefined) { return null; }
  if (typeof obj !== 'object' || !isPropValue(obj.value)) {
    throw new CrdtError('Checkpoint property register value is invalid');
  }
  return buildCheckpointRegister(obj, readCheckpointEventId(obj.eventId, format));
}

function buildCheckpointRegister(
  obj: SerializedLWWRegister,
  eventId: EventId | LegacyEventId,
): LWWRegister<PropValue> {
  if (obj.cleared === undefined) {
    return new LWWRegister(eventId, obj.value);
  }
  if (typeof obj.cleared !== 'boolean' || !obj.cleared || obj.value !== null) {
    throw new CrdtError('Checkpoint property register cleared flag is invalid');
  }
  return LWWRegister.clear<PropValue>(eventId);
}
