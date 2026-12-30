import z from 'zod';
import { LWWRegister } from '../../domain/crdt/LWW.ts';
import ConeRecordError from '../../domain/errors/ConeRecordError.ts';
import ConeAdmissionRecord from '../../domain/services/cone/ConeAdmissionRecord.ts';
import ConeAdmissionTally from '../../domain/services/cone/ConeAdmissionTally.ts';
import ConeUnprovenAdmissionRecord from '../../domain/services/cone/ConeUnprovenAdmissionRecord.ts';
import { Dot } from '../../domain/crdt/Dot.ts';
import VersionVector from '../../domain/crdt/VersionVector.ts';
import { recordedEntityAdmission } from '../../domain/entity/RecordedEntityAdmission.ts';
import type RetainedEntityAdmission from '../../domain/entity/RetainedEntityAdmission.ts';
import EntityAdmissionOrigin from '../../domain/types/EntityAdmissionOrigin.ts';
import ConeDotClaim from '../../domain/services/cone/ConeDotClaim.ts';
import ConeDotPage from '../../domain/services/cone/ConeDotPage.ts';
import ConeEdgeRecord from '../../domain/services/cone/ConeEdgeRecord.ts';
import ConeNodeRecord from '../../domain/services/cone/ConeNodeRecord.ts';
import type { ConeRecord } from '../../domain/services/cone/ConeRecord.ts';
import { isPropValue, type PropValue } from '../../domain/types/PropValue.ts';
import { EventId } from '../../domain/utils/EventId.ts';
import { compareStrings } from '../../domain/utils/StringComparison.ts';
import { requireAdmittedEvent } from '../../domain/services/cone/ConeRecordValidation.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import MessageCodecError from '../../domain/errors/MessageCodecError.ts';
import ConeRecordOverBound from '../../domain/services/cone/ConeRecordOverBound.ts';
import { DEFAULT_DECODE_BOUND, requireBoundedCbor } from '../codecs/CborCodec.ts';
import { decodeConcurrency, encodeConcurrency } from './ConeConcurrencyCborWire.ts';
import { decodeSelectionRecord, encodeSelectionRecord, type SelectionRecord } from './ConeSelectionCborWire.ts';
import { decodeEdgePostingRecord, encodeEdgePostingRecord } from './ConeEdgePostingCborWire.ts';
import { decodeReferenceRecord, encodeReferenceRecord } from './ConeReferenceCborWire.ts';
import GraphReferenceCborCodec from './GraphReferenceCborCodec.ts';
import ConeReferenceRecord from '../../domain/services/cone/ConeReferenceRecord.ts';
import OrdinalBitmapBlock from '../../domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryBranch from '../../domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../domain/retained/SelectionDirectoryBucket.ts';
import EdgePostingBranch from '../../domain/retained/EdgePostingBranch.ts';
import EdgePostingBucket from '../../domain/retained/EdgePostingBucket.ts';

const LINK_EVENT_WIRE = z.tuple([z.number(), z.string(), z.string(), z.number()]);
const EVENT_WIRE = LINK_EVENT_WIRE.nullable();
/**
 * One property register: `[key, event]` is a cleared register, and
 * `[key, event, value]` is a set register. A set register that keeps the
 * previous-version link of its write (#1334) adds the link as a fourth entry:
 * the events of the versions that the write's basis held, in event order. An empty
 * link is a first write. A register without the fourth entry recorded no link.
 * A cleared register that keeps a link is `[key, event, null, link, true]`: the
 * last entry tells it from a set of `null` (#1652).
 */
const PROP_WIRE = z.union([
  z.tuple([z.string(), EVENT_WIRE, z.null(), z.array(LINK_EVENT_WIRE), z.literal(true)]),
  z.tuple([z.string(), EVENT_WIRE, z.unknown(), z.array(LINK_EVENT_WIRE)]),
  z.tuple([z.string(), EVENT_WIRE, z.unknown()]),
  z.tuple([z.string(), EVENT_WIRE]),
]);
const PROPS_WIRE = z.array(PROP_WIRE);
const NODE_WIRE = z.object({
  kind: z.literal('node'), id: z.string(), adds: z.array(z.string()), tombs: z.array(z.string()),
  birth: EVENT_WIRE, clear: EVENT_WIRE, props: PROPS_WIRE,
  conc: z.unknown().optional(),
});
const EDGE_WIRE = z.object({
  kind: z.literal('edge'), key: z.string(), adds: z.array(z.string()), tombs: z.array(z.string()),
  birth: EVENT_WIRE, remove: EVENT_WIRE, props: PROPS_WIRE, conc: z.unknown().optional(),
});
const DOT_WIRE = z.object({
  kind: z.literal('dot'), set: z.enum(['node', 'edge']), writer: z.string(), page: z.number(),
  claims: z.array(z.tuple([z.number(), z.array(z.string()), z.array(z.string())])),
});

const TALLY_WIRE = z.object({ kind: z.literal('admission-tally'), writer: z.string(), count: z.number() });
const ORIGIN_WIRE = z.union([
  z.tuple([z.literal('allocated'), z.string(), z.string()]),
  z.tuple([z.literal('supplied-subject')]),
  z.tuple([z.literal('legacy-unrecorded')]),
]);
const ADMISSION_WIRE = z.object({
  kind: z.literal('admission'), writer: z.string(), ordinal: z.number(), subject: z.string(),
  props: z.array(z.tuple([z.string(), z.unknown()])), origin: ORIGIN_WIRE, dot: z.string(),
  event: z.tuple([z.number(), z.string(), z.string(), z.number()]), context: z.array(z.tuple([z.string(), z.number()])),
});
const UNPROVEN_WIRE = z.object({
  kind: z.literal('admission-unproven'), writer: z.string(), ordinal: z.number(), patch: z.string(),
  code: z.string(), message: z.string(),
});

/** The code of a refusal by the write-side decode-bound check. */
const OVER_BOUND = 'E_CONE_RECORD_OVER_BOUND';

type EventWire = z.infer<typeof EVENT_WIRE>;
type OriginWire = z.infer<typeof ORIGIN_WIRE>;
type AdmissionIndexRecord = ConeAdmissionTally | ConeAdmissionRecord | ConeUnprovenAdmissionRecord;
type PropsWire = z.infer<typeof PROPS_WIRE>;
type SetRegisterWire = Extract<PropsWire[number], { readonly length: 3 | 4 }>;
type LinkEventWire = z.infer<typeof LINK_EVENT_WIRE>;
type RegisterEncoded = [string, EventWire, null, LinkEventWire[], true] | [string, EventWire, PropValue, LinkEventWire[]] | [string, EventWire, PropValue] | [string, EventWire];
type PropsEncoded = RegisterEncoded[];

/**
 * CBOR codec for cone records. Encoding is deterministic: sets, registers
 * and claims are written in sorted order, so the same record always yields
 * the same blob and an unchanged record never rewrites its trie path.
 */
export default class ConeRecordCborCodec {
  readonly #codec: CodecPort;
  readonly #references: GraphReferenceCborCodec;

  constructor(codec: CodecPort) {
    this.#codec = codec;
    this.#references = new GraphReferenceCborCodec(codec);
  }

  encode(record: ConeRecord): Uint8Array {
    return this.#codec.encode(record instanceof ConeReferenceRecord ? encodeReferenceRecord(record, this.#references) : encodeRecord(record, this.#codec));
  }

  /**
   * Why `decode` would refuse the encoding of `record`, or null when it
   * reads back (#1292 F-1). The check and `decode` use one bound,
   * `DEFAULT_DECODE_BOUND`, whichever codec is injected. Any throw of the
   * check other than its own refusal is a defect, and is rethrown as it is.
   */
  overBound(record: ConeRecord): ConeRecordOverBound | null {
    const bytes = this.encode(record);
    try {
      requireBoundedCbor(bytes, ({ reason }) => new MessageCodecError(reason, { code: OVER_BOUND, context: { reason } }), DEFAULT_DECODE_BOUND);
    } catch (error) {
      if (error instanceof MessageCodecError && error.code === OVER_BOUND) {
        return new ConeRecordOverBound({ key: record.key(), encodedBytes: bytes.byteLength, reason: error.message });
      }
      throw error;
    }
    return null;
  }

  decode(bytes: Uint8Array): ConeRecord {
    const raw = this.#codec.decodeWithin<unknown>(bytes, DEFAULT_DECODE_BOUND);
    const record = decodeReferenceRecord(raw, this.#references) ?? decodeElement(raw, this.#codec) ?? decodeIndexRecord(raw);
    if (record === null) {
      throw corrupt('does not decode as a cone record');
    }
    return record;
  }
}

function encodeRecord(record: Exclude<ConeRecord, ConeReferenceRecord>, codec: CodecPort): object {
  if (record instanceof ConeNodeRecord) {
    return {
      kind: 'node', id: record.nodeId, adds: sorted(record.addDots), tombs: sorted(record.tombstones),
      birth: encodeEvent(record.birth), clear: encodeEvent(record.clear), props: encodeProps(record.props),
      ...encodeConcurrency(record.concurrency, codec),
    };
  }
  if (record instanceof ConeEdgeRecord) {
    return {
      kind: 'edge', key: record.edgeKey, adds: sorted(record.addDots), tombs: sorted(record.tombstones),
      birth: encodeEvent(record.birth), remove: encodeEvent(record.remove), props: encodeProps(record.props),
      ...encodeConcurrency(record.concurrency, codec),
    };
  }
  return encodeIndexRecord(record);
}

function encodeIndexRecord(record: Exclude<ConeRecord, ConeReferenceRecord | ConeNodeRecord | ConeEdgeRecord>): object {
  if (record instanceof EdgePostingBranch || record instanceof EdgePostingBucket) {
    return encodeEdgePostingRecord(record);
  }
  return isSelectionRecord(record) ? encodeSelectionRecord(record) : encodePage(record);
}

function isSelectionRecord(record: ConeRecord): record is SelectionRecord {
  return record instanceof OrdinalBitmapBlock || record instanceof SelectionDirectoryBranch || record instanceof SelectionDirectoryBucket;
}

function encodePage(record: ConeDotPage | AdmissionIndexRecord): object {
  if (record instanceof ConeAdmissionTally || record instanceof ConeAdmissionRecord || record instanceof ConeUnprovenAdmissionRecord) {
    return encodeAdmissionIndex(record);
  }
  const claims = [...record.claims].sort(([left], [right]) => left - right)
    .map(([counter, claim]) => [counter, sorted(claim.owners), sorted(claim.removers)]);
  return { kind: 'dot', set: record.set, writer: record.writerId, page: record.pageIndex, claims };
}

/** A page or index record: a dot page, an admission index record, a selection record or an edge posting record. */
function decodeIndexRecord(raw: unknown): ConeRecord | null {
  return decodeDotPage(raw) ?? decodeAdmissionIndex(raw) ?? decodeSelectionRecord(raw) ?? decodeEdgePostingRecord(raw);
}

function decodeElement(raw: unknown, codec: CodecPort): ConeNodeRecord | ConeEdgeRecord | null {
  return decodeNode(raw, codec) ?? decodeEdge(raw, codec);
}

function decodeNode(raw: unknown, codec: CodecPort): ConeNodeRecord | null {
  const parsed = NODE_WIRE.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  const wire = parsed.data;
  return new ConeNodeRecord({
    nodeId: wire.id, addDots: new Set(wire.adds), tombstones: new Set(wire.tombs),
    birth: decodeEvent(wire.birth), clear: decodeEvent(wire.clear), props: decodeProps(wire.props),
    concurrency: decodeConcurrency(wire.conc, codec),
  });
}

function decodeEdge(raw: unknown, codec: CodecPort): ConeEdgeRecord | null {
  const parsed = EDGE_WIRE.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  const wire = parsed.data;
  return new ConeEdgeRecord({
    edgeKey: wire.key, addDots: new Set(wire.adds), tombstones: new Set(wire.tombs),
    birth: decodeEvent(wire.birth), remove: decodeEvent(wire.remove), props: decodeProps(wire.props),
    concurrency: decodeConcurrency(wire.conc, codec),
  });
}

function decodeDotPage(raw: unknown): ConeDotPage | null {
  const parsed = DOT_WIRE.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  const wire = parsed.data;
  return new ConeDotPage({
    set: wire.set, writerId: wire.writer, pageIndex: wire.page,
    claims: new Map(wire.claims.map(([counter, owners, removers]) => [
      counter, new ConeDotClaim({ owners: new Set(owners), removers: new Set(removers) }),
    ])),
  });
}


function encodeAdmissionIndex(record: AdmissionIndexRecord): object {
  if (record instanceof ConeAdmissionTally) {
    return { kind: 'admission-tally', writer: record.writerId, count: record.count };
  }
  if (record instanceof ConeUnprovenAdmissionRecord) {
    return {
      kind: 'admission-unproven', writer: record.writerId, ordinal: record.ordinal, patch: record.patchSha,
      code: record.code, message: record.message,
    };
  }
  return { kind: 'admission', writer: record.writerId, ordinal: record.ordinal, ...encodeAdmission(record.admission) };
}

function encodeAdmission(admission: RetainedEntityAdmission): object {
  const { eventId } = admission;
  return {
    subject: admission.subject,
    props: Object.entries(admission.properties).sort(([left], [right]) => compareStrings(left, right)),
    origin: encodeOrigin(admission.origin),
    dot: Dot.encode(admission.dot),
    event: [eventId.lamport, eventId.writerId, eventId.patchSha, eventId.opIndex],
    context: [...admission.context.entries()].sort(([left], [right]) => compareStrings(left, right)),
  };
}

function encodeOrigin(origin: EntityAdmissionOrigin): OriginWire {
  if (origin.namespace !== null && origin.allocationDot !== null) {
    return ['allocated', origin.namespace, Dot.encode(origin.allocationDot)];
  }
  return origin.kind === 'supplied-subject' ? ['supplied-subject'] : ['legacy-unrecorded'];
}

function decodeAdmissionIndex(raw: unknown): AdmissionIndexRecord | null {
  const tally = TALLY_WIRE.safeParse(raw);
  if (tally.success) {
    return new ConeAdmissionTally({ writerId: tally.data.writer, count: tally.data.count });
  }
  const unproven = UNPROVEN_WIRE.safeParse(raw);
  if (unproven.success) {
    const wire = unproven.data;
    return new ConeUnprovenAdmissionRecord({
      writerId: wire.writer, ordinal: wire.ordinal, patchSha: wire.patch, code: wire.code, message: wire.message,
    });
  }
  return decodeAdmission(raw);
}

function decodeAdmission(raw: unknown): ConeAdmissionRecord | null {
  const parsed = ADMISSION_WIRE.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  const wire = parsed.data;
  const admission = recordedEntityAdmission({
    context: VersionVector.from(new Map(wire.context)),
    dot: Dot.decode(wire.dot),
    eventId: new EventId(wire.event[0], wire.event[1], wire.event[2], wire.event[3]),
    origin: decodeOrigin(wire.origin),
    properties: decodeAdmissionProps(wire.props),
    subject: wire.subject,
  });
  return new ConeAdmissionRecord({ writerId: wire.writer, ordinal: wire.ordinal, admission });
}

function decodeOrigin(wire: OriginWire): EntityAdmissionOrigin {
  if (wire[0] === 'allocated') {
    return EntityAdmissionOrigin.allocated(wire[1], Dot.decode(wire[2]));
  }
  return wire[0] === 'supplied-subject' ? EntityAdmissionOrigin.suppliedSubject() : EntityAdmissionOrigin.legacyUnrecorded();
}

function decodeAdmissionProps(wire: ReadonlyArray<readonly [string, unknown]>): Record<string, PropValue> {
  const properties = new Map<string, PropValue>();
  for (const [key, value] of wire) {
    if (!isPropValue(value)) {
      throw corrupt('has an entity admission property with an unsupported value');
    }
    properties.set(key, value);
  }
  return Object.fromEntries(properties);
}

function encodeLinkEvent(event: EventId): LinkEventWire {
  return [event.lamport, event.writerId, event.patchSha, event.opIndex];
}

function decodeLinkEvent(wire: LinkEventWire): EventId {
  return new EventId(wire[0], wire[1], wire[2], wire[3]);
}

function encodeEvent(event: EventId | null): EventWire {
  return event === null ? null : encodeLinkEvent(event);
}

function decodeEvent(wire: EventWire): EventId | null {
  return wire === null ? null : decodeLinkEvent(wire);
}

function encodeProps(props: ReadonlyMap<string, LWWRegister<PropValue>>): PropsEncoded {
  return [...props].sort(([left], [right]) => compareStrings(left, right))
    .map(([key, register]) => encodeRegister(key, register));
}

/** A register without a previous-version link is written as it was before the link existed (#1334). */
function encodeRegister(key: string, register: LWWRegister<PropValue>): RegisterEncoded {
  const event = encodeRegisterEvent(register);
  const { previous } = register;
  if (register.cleared) {
    return previous === undefined ? [key, event] : [key, event, null, previous.map(encodeLinkEvent), true];
  }
  return previous === undefined
    ? [key, event, register.value]
    : [key, event, register.value, previous.map(encodeLinkEvent)];
}

function encodeRegisterEvent(register: LWWRegister<PropValue>): EventWire {
  return encodeEvent(requireAdmittedEvent(register.eventId, 'property register'));
}

function decodeProps(wire: PropsWire): Map<string, LWWRegister<PropValue>> {
  const props = new Map<string, LWWRegister<PropValue>>();
  for (const entry of wire) {
    props.set(entry[0], decodeRegister(entry));
  }
  return props;
}

function decodeRegister(entry: PropsWire[number]): LWWRegister<PropValue> {
  const event = decodeEvent(entry[1]);
  if (event === null) {
    throw corrupt('has a property register without an event');
  }
  if (entry.length === 2) {
    return LWWRegister.clear<PropValue>(event);
  }
  if (entry.length === 5) {
    return LWWRegister.clear<PropValue>(event, entry[3].map(decodeLinkEvent));
  }
  return decodeSetRegister(event, entry);
}

function decodeSetRegister(event: EventId, entry: SetRegisterWire): LWWRegister<PropValue> {
  const value = entry[2];
  if (!isPropValue(value)) {
    throw corrupt('has a property register with an unsupported value');
  }
  return LWWRegister.set<PropValue>(event, value, entry.length === 4 ? entry[3].map(decodeLinkEvent) : undefined);
}

function sorted(values: Iterable<string>): string[] {
  return [...values].sort(compareStrings);
}

function corrupt(detail: string): ConeRecordError {
  return new ConeRecordError(`Stored cone record ${detail}`, { code: 'E_CONE_RECORD_CORRUPT' });
}
