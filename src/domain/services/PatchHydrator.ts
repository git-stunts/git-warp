import VersionVector from '../crdt/VersionVector.ts';
import { Dot } from '../crdt/Dot.ts';
import PatchError from '../errors/PatchError.ts';
import type LogFields from '../types/log/LogFields.ts';
import Patch from '../types/Patch.ts';
import type { PatchOp } from '../types/ops/unions.ts';
import type EntityAdmissionBoundary from '../types/EntityAdmissionBoundary.ts';
import type { OpLike } from './OpLike.ts'; // nosemgrep: ts-no-like-types -- 0025C
import { hydrateKnownDecodedOp } from './OpNormalizer.ts';
import AttachmentKey from '../graph/AttachmentKey.ts';
import GraphIdentity from '../graph/reference/GraphIdentity.ts';
import GraphReferenceWireBoundary, { LIVE_REFERENCE_KIND, OWNED_REFERENCE_KIND, type GraphReferenceWire } from '../graph/reference/GraphReferenceWireBoundary.ts';
import type { ReferenceOwner } from '../graph/reference/OwnershipFact.ts';
import ReferenceAttach from '../types/ops/ReferenceAttach.ts';
import { EventId } from '../utils/EventId.ts';
import { requirePreviousEventsCount } from '../utils/previousEvents.ts';

type DecodedRecord = { readonly [key: string]: unknown };
type ContextValue = VersionVector | Record<string, number>;

const OP_NORMALIZERS = Object.freeze({
  BlobValue: normalizeDecodedBlobValue,
  EdgeAdd: normalizeDecodedEdgeAdd,
  EdgePropSet: normalizeDecodedEdgePropSet,
  EdgeRemove: normalizeDecodedEdgeRemove,
  NodeAdd: normalizeDecodedNodeAdd,
  NodePropSet: normalizeDecodedNodePropSet,
  NodeRemove: normalizeDecodedNodeRemove,
  PropSet: normalizeDecodedPropSet,
  PropertyClear: normalizeDecodedPropertyClear,
  ReferenceAttach: normalizeDecodedReferenceAttach,
});

type DecodedOpType = keyof typeof OP_NORMALIZERS;

function failPatch(message: string, context?: LogFields): never {
  throw new PatchError(message, context === undefined ? undefined : { context });
}

function isRecord(value: unknown): value is DecodedRecord {
  return value !== null && value !== undefined && typeof value === 'object' && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  return Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return isUnknownArray(value) && value.every(isString);
}

function isStringSet(value: unknown): value is ReadonlySet<string> {
  return value instanceof Set && [...value].every(isString);
}

function isDecodedOpType(value: unknown): value is DecodedOpType {
  return isString(value) && Object.hasOwn(OP_NORMALIZERS, value);
}

function expectRecord(value: unknown, label: string): DecodedRecord { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (!isRecord(value)) {
    failPatch(`Decoded patch ${label} must be an object`, {
      label,
      actual: typeof value,
    });
  }
  return value;
}

function expectArray(value: unknown, field: string): readonly unknown[] { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (!isUnknownArray(value)) {
    failPatch(`Decoded patch field '${field}' must be an array`, {
      field,
      actual: typeof value,
    });
  }
  return value;
}

function readOptionalString(record: DecodedRecord, field: string): string | undefined {
  const value = record[field];
  return isString(value) ? value : undefined;
}

function readRequiredString(value: unknown, field: string): string { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (!isString(value)) {
    failPatch(`Decoded patch requires string '${field}'`, {
      field,
      actual: typeof value,
    });
  }
  return value;
}

function readRequiredInteger(value: unknown, field: string): number { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (!isInteger(value)) {
    failPatch(`Decoded patch requires integer '${field}'`, {
      field,
      actual: typeof value,
    });
  }
  return value;
}

function readStringArray(value: unknown, field: string): string[] | undefined { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (value === null || value === undefined) {
    return undefined;
  }
  if (!isStringArray(value)) {
    failPatch(`Decoded patch field '${field}' must be an array of strings`, {
      field,
      actual: typeof value,
    });
  }
  return [...value];
}

function readContextFromMap(context: ReadonlyMap<unknown, unknown>): Record<string, number> { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  const normalized: Record<string, number> = {};
  for (const [key, value] of context) {
    if (!isString(key) || !isInteger(value)) {
      failPatch('Decoded patch context Map must contain string -> number entries', {
        keyType: typeof key,
        valueType: typeof value,
      });
    }
    normalized[key] = value;
  }
  return normalized;
}

function readContextFromRecord(context: DecodedRecord): Record<string, number> {
  const normalized: Record<string, number> = {};
  for (const [key, value] of Object.entries(context)) {
    if (!isInteger(value)) {
      failPatch(`Decoded patch context '${key}' must be a number`, {
        key,
        actual: typeof value,
      });
    }
    normalized[key] = value;
  }
  return normalized;
}

function readContext(value: unknown): ContextValue { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (value === null || value === undefined) {
    return {};
  }
  if (value instanceof VersionVector) {
    return value;
  }
  if (value instanceof Map) {
    return readContextFromMap(value);
  }
  return readContextFromRecord(expectRecord(value, 'context'));
}

function readDotWriterId(dot: DecodedRecord, opType: string): string {
  const { writerId } = dot;
  if (isString(writerId)) {
    return writerId;
  }
  const { writer } = dot;
  if (isString(writer)) {
    return writer;
  }
  return failPatch(`${opType} dot requires writerId/writer`, {
    opType,
    actual: typeof writerId,
  });
}

function readDotCounter(dot: DecodedRecord, opType: string): number {
  const { counter } = dot;
  if (isInteger(counter)) {
    return counter;
  }
  const { seq } = dot;
  if (isInteger(seq)) {
    return seq;
  }
  return failPatch(`${opType} dot requires integer counter/seq`, {
    opType,
    actual: typeof counter,
  });
}

function readTupleDot(dot: readonly unknown[], opType: string): Dot { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  const [writerId, counter] = dot;
  if (dot.length !== 2 || !isString(writerId) || !isInteger(counter)) {
    failPatch(`${opType} dot tuple must be [writerId, counter]`, {
      opType,
      actual: typeof dot,
    });
  }
  return new Dot(writerId, counter);
}

function readRecordDot(dot: DecodedRecord, opType: string): Dot {
  return new Dot(readDotWriterId(dot, opType), readDotCounter(dot, opType));
}

function normalizeDot(dot: unknown, opType: string): Dot { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (isUnknownArray(dot)) {
    return readTupleDot(dot, opType);
  }
  return readRecordDot(expectRecord(dot, `${opType}.dot`), opType);
}

function readObservedDots(record: DecodedRecord): Iterable<string> | undefined {
  const { observedDots } = record;
  if (isStringArray(observedDots) || isStringSet(observedDots)) {
    return observedDots;
  }
  return undefined;
}

function normalizeDecodedNodeAdd(record: DecodedRecord): OpLike { // nosemgrep: ts-no-like-types -- 0025C
  const node = readOptionalString(record, 'node') ?? readOptionalString(record, 'id');
  return {
    type: 'NodeAdd',
    ...(node !== undefined ? { node } : {}),
    dot: normalizeDot(record['dot'], 'NodeAdd'),
  };
}

function normalizeDecodedEdgeAdd(record: DecodedRecord): OpLike { // nosemgrep: ts-no-like-types -- 0025C
  const from = readOptionalString(record, 'from');
  const to = readOptionalString(record, 'to');
  const label = readOptionalString(record, 'label');
  return {
    type: 'EdgeAdd',
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
    ...(label !== undefined ? { label } : {}),
    dot: normalizeDot(record['dot'], 'EdgeAdd'),
  };
}

function normalizeDecodedNodeRemove(record: DecodedRecord): OpLike { // nosemgrep: ts-no-like-types -- 0025C
  const node = readOptionalString(record, 'node');
  const observedDots = readObservedDots(record);
  return {
    type: 'NodeRemove',
    ...(node !== undefined ? { node } : {}),
    ...(observedDots !== undefined ? { observedDots } : {}),
  };
}

function normalizeDecodedEdgeRemove(record: DecodedRecord): OpLike { // nosemgrep: ts-no-like-types -- 0025C
  const from = readOptionalString(record, 'from');
  const to = readOptionalString(record, 'to');
  const label = readOptionalString(record, 'label');
  const observedDots = readObservedDots(record);
  return {
    type: 'EdgeRemove',
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(observedDots !== undefined ? { observedDots } : {}),
  };
}

/** One event of a previous-version link: a record of the four fields of an `EventId`. */
function readPreviousEvent(entry: DecodedRecord[string], opType: string): EventId {
  const record = expectRecord(entry, `${opType}.previous entry`);
  return new EventId(
    readRequiredInteger(record['lamport'], 'previous.lamport'),
    readRequiredString(record['writerId'], 'previous.writerId'),
    readRequiredString(record['patchSha'], 'previous.patchSha'),
    readRequiredInteger(record['opIndex'], 'previous.opIndex'),
  );
}

/**
 * The previous-version link of a decoded property set or clear (#1334). A record
 * without the field is an old patch: the link stays absent, and it is never
 * read as an empty one. Any value but an array of event records is refused.
 */
function readPreviousEvents(record: DecodedRecord, opType: string): { readonly previous?: readonly EventId[] } {
  const { previous } = record;
  if (previous === undefined) {
    return {};
  }
  if (!isUnknownArray(previous)) {
    return failPatch(`${opType} field 'previous' must be an array of events`, { opType, actual: typeof previous });
  }
  requirePreviousEventsCount(previous.length);
  return { previous: previous.map((entry) => readPreviousEvent(entry, opType)) };
}

function normalizeDecodedPropSet(record: DecodedRecord): OpLike { // nosemgrep: ts-no-like-types -- 0025C
  const node = readOptionalString(record, 'node');
  const key = readOptionalString(record, 'key');
  return {
    type: 'PropSet',
    ...(node !== undefined ? { node } : {}),
    ...(key !== undefined ? { key } : {}),
    value: record['value'],
    ...readPreviousEvents(record, 'PropSet'),
  };
}

function normalizeDecodedPropertyClear(record: DecodedRecord): OpLike { // nosemgrep: ts-no-like-types -- 0025C
  const node = readOptionalString(record, 'node');
  const key = readOptionalString(record, 'key');
  return {
    type: 'PropertyClear',
    ...(node !== undefined ? { node } : {}),
    ...(key !== undefined ? { key } : {}),
    ...readPreviousEvents(record, 'PropertyClear'),
  };
}

function normalizeDecodedNodePropSet(record: DecodedRecord): OpLike { // nosemgrep: ts-no-like-types -- 0025C
  const node = readOptionalString(record, 'node');
  const key = readOptionalString(record, 'key');
  return {
    type: 'NodePropSet',
    ...(node !== undefined ? { node } : {}),
    ...(key !== undefined ? { key } : {}),
    value: record['value'],
    ...readPreviousEvents(record, 'NodePropSet'),
  };
}

function normalizeDecodedEdgePropSet(record: DecodedRecord): OpLike { // nosemgrep: ts-no-like-types -- 0025C
  const from = readOptionalString(record, 'from');
  const to = readOptionalString(record, 'to');
  const label = readOptionalString(record, 'label');
  const key = readOptionalString(record, 'key');
  return {
    type: 'EdgePropSet',
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(key !== undefined ? { key } : {}),
    value: record['value'],
    ...readPreviousEvents(record, 'EdgePropSet'),
  };
}

function normalizeDecodedBlobValue(record: DecodedRecord): OpLike { // nosemgrep: ts-no-like-types -- 0025C
  const node = readOptionalString(record, 'node');
  const oid = readOptionalString(record, 'oid');
  return {
    type: 'BlobValue',
    ...(node !== undefined ? { node } : {}),
    ...(oid !== undefined ? { oid } : {}),
  };
}

/** A decoded graph reference attach (#819); the domain constructors validate every part. */
function normalizeDecodedReferenceAttach(record: DecodedRecord): ReferenceAttach {
  return new ReferenceAttach({
    graph: new GraphIdentity(readRequiredString(record['graph'], 'graph')),
    owner: readReferenceOwner(readRequiredStringArray(record['owner'], 'owner')),
    slot: new AttachmentKey(readRequiredString(record['slot'], 'slot')),
    reference: GraphReferenceWireBoundary.referenceOf(readReferenceWire(expectRecord(record['reference'], 'ReferenceAttach.reference'))),
    observed: readRequiredStringArray(record['observed'], 'observed'),
    dots: expectArray(record['dots'], 'dots').map((dot) => normalizeDot(dot, 'ReferenceAttach')),
  });
}

/** `[node]` names a node owner; `[from, to, label]` names an edge owner. */
function readReferenceOwner(owner: readonly string[]): ReferenceOwner {
  return GraphReferenceWireBoundary.ownerOf(owner)
    ?? failPatch('ReferenceAttach owner must be [node] or [from, to, label]', { length: owner.length });
}

function readReferenceWire(record: DecodedRecord): GraphReferenceWire {
  const handle = expectRecord(record['handle'], 'ReferenceAttach.reference.handle');
  const common = {
    graph: readRequiredString(record['graph'], 'reference.graph'),
    handle: { kind: readRequiredString(handle['kind'], 'reference.handle.kind'), schema: readRequiredInteger(handle['schema'], 'reference.handle.schema') },
    capabilities: readRequiredStringArray(record['capabilities'], 'reference.capabilities'),
  };
  const { kind, repository } = record;
  if (kind === OWNED_REFERENCE_KIND) {
    return { ...common, kind, pin: readRequiredString(record['pin'], 'reference.pin') };
  }
  if (kind === LIVE_REFERENCE_KIND) {
    return { ...common, kind, repository: repository === null ? null : readRequiredString(repository, 'reference.repository') };
  }
  return failPatch('ReferenceAttach reference kind must be owned or live', { kind: typeof kind });
}

function readRequiredStringArray(value: DecodedRecord[string], field: string): string[] {
  return readStringArray(value, field) ?? failPatch(`Decoded patch requires string array '${field}'`, { field });
}

function readDecodedOpType(record: DecodedRecord): DecodedOpType {
  const { type } = record;
  if (!isString(type)) {
    failPatch("Decoded op requires string 'type'", { actual: typeof type });
  }
  if (!isDecodedOpType(type)) {
    failPatch(`Decoded patch contains unknown op type '${type}'`, { opType: type }); // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  }
  return type;
}

function normalizeDecodedOp(rawOp: unknown): OpLike { // nosemgrep: ts-no-like-types -- 0025C; nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  const record = expectRecord(rawOp, 'op');
  return OP_NORMALIZERS[readDecodedOpType(record)](record);
}

function readOps(value: unknown): PatchOp[] { // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  const ops = expectArray(value, 'ops');
  const normalized: PatchOp[] = [];
  for (const rawOp of ops) {
    normalized.push(hydrateKnownDecodedOp(normalizeDecodedOp(rawOp)));
  }
  return normalized;
}

/**
 * `op` with its runtime class when it is a reference attach that lost it, as
 * the ops of a stored strand intent do. Admission reads the class, so a plain
 * attach must pass here first (#1643). Any other op is returned as it is.
 */
export function hydrateReferenceAttach(op: object): object {
  if (op instanceof ReferenceAttach) {
    return op;
  }
  const record = expectRecord(op, 'op');
  return record['type'] === 'ReferenceAttach' ? normalizeDecodedReferenceAttach(record) : op;
}

export function hydrateDecodedPatch(
  decoded: unknown, // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  entityAdmissions: readonly EntityAdmissionBoundary[] | undefined,
): Patch {
  const record = expectRecord(decoded, 'root');
  const { schema } = record;
  const { writer } = record;
  const { lamport } = record;

  return new Patch({
    schema: schema === 3 ? 3 : 2,
    writer: readRequiredString(writer, 'writer'),
    lamport: readRequiredInteger(lamport, 'lamport'),
    context: readContext(record['context']),
    ops: readOps(record['ops']),
    reads: readStringArray(record['reads'], 'reads'),
    writes: readStringArray(record['writes'], 'writes'),
    entityAdmissions,
  });
}
