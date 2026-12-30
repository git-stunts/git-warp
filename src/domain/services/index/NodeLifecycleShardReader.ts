/**
 * Boundary reader for node lifecycle shards.
 *
 * Validates one decoded `life_XX.cbor` payload into NodeLifecycleRecords,
 * and the `life_receipt.cbor` payload against the root's record shards.
 * Only the canonical form the encoder writes is accepted: records in
 * ascending node id order, an empty reserved pending-removal slot, registers
 * in ascending key order, and tombstoned dots in ascending order. Anything
 * else is a malformed shard.
 *
 * Payload, schema 4 (written):
 *   { schemaVersion: 4, entries: [[nodeId, [birth, clear, [], [[key, event]...], [dot...], [liveDot...]]]...] }
 * A record that leaves live dots out has one more field, `true` (see NodeLiveDots).
 * Payload, schema 3 (read only; its records carry no live dots):
 *   { schemaVersion: 3, entries: [[nodeId, [birth, clear, [], [[key, event]...], [dot...]]]...] }
 * Payload, schema 2 (read only; its records carry no tombstoned dots):
 *   { schemaVersion: 2, entries: [[nodeId, [birth, clear, [], [[key, event]...]]]...] }
 * where each event is [lamport, writerId, patchSha, opIndex], birth and
 * clear are null when absent, and each dot is an encoded dot. The schema-4
 * receipt also has `tombstonedDotLimits`, one encoded dot for each writer.
 *
 * @module domain/services/index/NodeLifecycleShardReader
 */

import { NodeLifecycleReceipt } from '../../artifacts/NodeLifecycleReceipt.ts';
import { NodeLifecycleRecord } from '../../artifacts/NodeLifecycleRecord.ts';
import NodeLiveDots from '../../artifacts/NodeLiveDots.ts';
import {
  NODE_LIFECYCLE_SHARD_SCHEMA_VERSION,
  NODE_LIFECYCLE_SHARD_SCHEMA_WITHOUT_TOMBSTONED_DOTS,
  READABLE_NODE_LIFECYCLE_SCHEMA_VERSIONS,
} from '../../artifacts/NodeLifecycleShard.ts';
import TombstonedDotLimits from '../../artifacts/TombstonedDotLimits.ts';
import IndexError from '../../errors/IndexError.ts';
import WarpError from '../../errors/WarpError.ts';
import type CodecValue from '../../types/codec/CodecValue.ts';
import { EventId } from '../../utils/EventId.ts';
import type LegacyEventId from '../../utils/LegacyEventId.ts';
import { readCheckpointEventId } from '../state/CheckpointEventIdBoundary.ts';
import computeShardKey from '../../utils/shardKey.ts';

/** Bundle member that marks an index root as carrying node lifecycle records. */
export const NODE_LIFECYCLE_RECEIPT_PATH = 'life_receipt.cbor';

const NODE_LIFECYCLE_PATH_PREFIX = 'life_';
const NODE_LIFECYCLE_SHARD_PATH = /^life_[0-9a-f]{2}\.cbor$/u;
const ENVELOPE_KEYS = 'entries,schemaVersion';
const RECEIPT_KEYS = 'floatingTombstones,nodeCount,schemaVersion,shardCount,tombstonedDotLimits';
const RECEIPT_KEYS_WITHOUT_DOT_LIMITS = 'floatingTombstones,nodeCount,schemaVersion,shardCount';
const PAIR_FIELDS = 2;
const RECORD_FIELDS = 6;
const RECORD_FIELDS_WITHOUT_LIVE_DOTS = 5;
const RECORD_FIELDS_WITHOUT_TOMBSTONED_DOTS = 4;
const EVENT_FIELDS = 4;

type CodecRecord = { readonly [key: string]: CodecValue };

/** Bundle member path of the lifecycle shard for one shard key. */
export function nodeLifecycleShardPathForKey(shardKey: string): string {
  return `${NODE_LIFECYCLE_PATH_PREFIX}${shardKey}.cbor`;
}

/** Bundle member path of the lifecycle shard that holds `nodeId`'s record. */
export function nodeLifecycleShardPath(nodeId: string): string {
  return nodeLifecycleShardPathForKey(computeShardKey(nodeId));
}

/** Decodes one lifecycle shard into its records, keyed by node id. */
export function decodeNodeLifecycleShard(
  decoded: CodecValue,
  path: string,
): ReadonlyMap<string, NodeLifecycleRecord> {
  const records = new Map<string, NodeLifecycleRecord>();
  const { schemaVersion, entries } = requireEnvelope(decoded, path);
  let previous = '';
  for (const entry of entries) {
    const record = decodeRecord(entry, path, schemaVersion);
    if (previous >= record.nodeId || nodeLifecycleShardPath(record.nodeId) !== path) {
      throw malformed(path, 'records must be ascending by node id and routed to this shard');
    }
    records.set(record.nodeId, record);
    previous = record.nodeId;
  }
  return records;
}

/** True for a `life_XX.cbor` record shard path; false for the receipt and every other member. */
export function isNodeLifecycleShardPath(path: string): boolean {
  return NODE_LIFECYCLE_SHARD_PATH.test(path);
}

/**
 * Decodes the lifecycle receipt and checks it against the record shards the
 * index root actually carries. A receipt whose schema version this reader
 * does not read, or whose shard count differs from the `life_XX` members
 * present, marks a damaged or partially written root: a missing record shard
 * would otherwise read as "no record".
 */
export function decodeNodeLifecycleReceipt(
  decoded: CodecValue,
  memberPaths: readonly string[],
): NodeLifecycleReceipt {
  const path = NODE_LIFECYCLE_RECEIPT_PATH;
  if (!isCodecRecord(decoded)) {
    throw malformed(path, 'invalid receipt envelope');
  }
  const schemaVersion = requireReadableSchemaVersion(decoded['schemaVersion'], path, 'receipt');
  const hasLimits = schemaVersion === NODE_LIFECYCLE_SHARD_SCHEMA_VERSION;
  requireReceiptKeys(decoded, hasLimits ? RECEIPT_KEYS : RECEIPT_KEYS_WITHOUT_DOT_LIMITS);
  const receipt = validated(path, () => new NodeLifecycleReceipt({
    schemaVersion,
    nodeCount: requireNumber(decoded['nodeCount'], path),
    shardCount: requireNumber(decoded['shardCount'], path),
    floatingTombstones: requireDots(decoded['floatingTombstones'], path),
    tombstonedDotLimits: hasLimits ? new TombstonedDotLimits(requireDots(decoded['tombstonedDotLimits'], path)) : null,
  }));
  const present = memberPaths.filter(isNodeLifecycleShardPath).length;
  if (present !== receipt.shardCount) {
    throw malformed(
      path,
      `receipt records ${String(receipt.shardCount)} lifecycle shards, root carries ${String(present)}`,
    );
  }
  return receipt;
}

function requireReceiptKeys(decoded: CodecRecord, keys: string): void {
  if (Object.keys(decoded).sort().join(',') !== keys) {
    throw malformed(NODE_LIFECYCLE_RECEIPT_PATH, 'invalid receipt envelope');
  }
}

function requireDots(value: CodecValue | undefined, path: string): readonly string[] {
  return requireArray(value, path).map((dot) => requireString(dot, path));
}

function requireEnvelope(
  decoded: CodecValue,
  path: string,
): { readonly schemaVersion: number; readonly entries: readonly CodecValue[] } {
  if (!isCodecRecord(decoded) || Object.keys(decoded).sort().join(',') !== ENVELOPE_KEYS) {
    throw malformed(path, 'invalid schema envelope');
  }
  const schemaVersion = requireReadableSchemaVersion(decoded['schemaVersion'], path, 'shard');
  return { schemaVersion, entries: requireArray(decoded['entries'], path) };
}

function requireReadableSchemaVersion(value: CodecValue | undefined, path: string, member: string): number {
  if (typeof value !== 'number' || !READABLE_NODE_LIFECYCLE_SCHEMA_VERSIONS.has(value)) {
    throw malformed(path, `unsupported node lifecycle ${member} schema version`);
  }
  return value;
}

/** A schema-3 record has no live dots, and a schema-2 record has no tombstoned dots either. */
function recordFieldCount(schemaVersion: number): number {
  if (schemaVersion === NODE_LIFECYCLE_SHARD_SCHEMA_VERSION) {
    return RECORD_FIELDS;
  }
  return schemaVersion === NODE_LIFECYCLE_SHARD_SCHEMA_WITHOUT_TOMBSTONED_DOTS
    ? RECORD_FIELDS_WITHOUT_TOMBSTONED_DOTS
    : RECORD_FIELDS_WITHOUT_LIVE_DOTS;
}

function decodeRecord(entry: CodecValue, path: string, schemaVersion: number): NodeLifecycleRecord {
  const [nodeId, fields] = requireTuple(entry, PAIR_FIELDS, path);
  const fieldCount = recordFieldCount(schemaVersion);
  const { values: [birth, clear, pending, registers, dots, live], complete } = recordFields(fields, fieldCount, path);
  const decodedRegisters = requireArray(registers, path).map((register) => decodeRegister(register, path));
  return validated(path, () => new NodeLifecycleRecord({
    nodeId: requireString(nodeId, path),
    birth: birth === null ? null : decodeEvent(birth, path),
    clear: clear === null ? null : decodeEvent(clear, path),
    pendingRemoves: requireArray(pending, path).map((removal) => decodeEvent(removal, path)),
    registers: decodedRegisters.map(({ key, event }) => [key, event]),
    clearedRegisters: decodedRegisters.filter(({ cleared }) => cleared).map(({ key }) => key),
    tombstonedDots: fieldCount === RECORD_FIELDS_WITHOUT_TOMBSTONED_DOTS ? [] : requireDots(dots, path),
    liveDots: fieldCount === RECORD_FIELDS ? new NodeLiveDots({ dots: requireDots(live, path), complete }) : null,
  }));
}

/** The fields of a record. Only a record with live dots can have the marker that some are left out. */
function recordFields(
  value: CodecValue | undefined,
  count: number,
  path: string,
): { readonly values: readonly CodecValue[]; readonly complete: boolean } {
  const fields = requireArray(value, path);
  const marked = count === RECORD_FIELDS && fields.length === RECORD_FIELDS + 1 && fields[RECORD_FIELDS] === true;
  return { values: marked ? fields : requireTuple(fields, count, path), complete: !marked };
}

function decodeRegister(
  value: CodecValue,
  path: string,
): Readonly<{ readonly key: string; readonly event: EventId | LegacyEventId; readonly cleared: boolean }> {
  const tuple = requireArray(value, path);
  if (tuple.length !== PAIR_FIELDS && tuple.length !== 3) {
    throw malformed(path, 'expected register tuple of 2 or 3 fields');
  }
  const cleared = decodeRegisterCleared(tuple, path);
  return { key: requireString(tuple[0], path), event: decodeRegisterEvent(tuple[1], path), cleared };
}

function decodeRegisterCleared(tuple: readonly CodecValue[], path: string): boolean {
  if (tuple.length === PAIR_FIELDS) {
    return false;
  }
  if (tuple[2] !== true) {
    throw malformed(path, 'expected cleared register marker to be true');
  }
  return true;
}

/** Register tuples share the complete checkpoint identity form; lifecycle events stay modern. */
function decodeRegisterEvent(value: CodecValue | undefined, path: string): EventId | LegacyEventId {
  const [lamport, writerId, patchSha, opIndex] = requireTuple(value, EVENT_FIELDS, path);
  return validated(path, () => readCheckpointEventId({
    lamport: requireNumber(lamport, path), writerId: requireString(writerId, path),
    patchSha: requireString(patchSha, path), opIndex: requireNumber(opIndex, path),
  }, 'full-v7'));
}

function decodeEvent(value: CodecValue | undefined, path: string): EventId {
  const [lamport, writerId, patchSha, opIndex] = requireTuple(value, EVENT_FIELDS, path);
  return validated(path, () => new EventId(
    requireNumber(lamport, path),
    requireString(writerId, path),
    requireString(patchSha, path),
    requireNumber(opIndex, path),
  ));
}

function requireTuple(value: CodecValue | undefined, length: number, path: string): readonly CodecValue[] {
  const tuple = requireArray(value, path);
  if (tuple.length !== length) {
    throw malformed(path, `expected ${String(length)} fields`);
  }
  return tuple;
}

function requireArray(value: CodecValue | undefined, path: string): readonly CodecValue[] {
  if (!isCodecArray(value)) {
    throw malformed(path, 'expected an array');
  }
  return value;
}

function requireString(value: CodecValue | undefined, path: string): string {
  if (typeof value !== 'string') {
    throw malformed(path, 'expected a string');
  }
  return value;
}

function requireNumber(value: CodecValue | undefined, path: string): number {
  if (typeof value !== 'number') {
    throw malformed(path, 'expected a number');
  }
  return value;
}

/** Runs a validating constructor and reports its refusal as a malformed shard. */
function validated<T>(path: string, construct: () => T): T {
  try {
    return construct();
  } catch (error) {
    if (error instanceof WarpError && !(error instanceof IndexError)) {
      throw malformed(path, error.message);
    }
    throw error;
  }
}

function isCodecArray(value: CodecValue | undefined): value is readonly CodecValue[] {
  return Array.isArray(value);
}

function isCodecRecord(value: CodecValue): value is CodecRecord {
  if (value === null || typeof value !== 'object' || isCodecArray(value)) {
    return false;
  }
  const prototype = Reflect.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function malformed(path: string, reason: string): IndexError {
  return new IndexError(`NodeLifecycleShardReader: invalid shard '${path}' (${reason})`, {
    code: 'E_INDEX_SHARD_MALFORMED',
    context: { path, reason },
  });
}
