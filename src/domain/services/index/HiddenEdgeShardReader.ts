/**
 * Boundary reader for hidden edge shards (#1663). Validates one decoded
 * `life_hidden_XX.cbor` payload into HiddenEdgeRecords, and accepts only the
 * canonical form that the encoder writes:
 *
 *   { schemaVersion: 4, entries: [[nodeId, [out, in] | null]...] }
 *
 * where `out` and `in` are ascending lists of [neighborId, label], and null
 * marks a node with more edges than the record may list. The edges of such a
 * node are also in the records of their other endpoints (#1682).
 *
 * @module domain/services/index/HiddenEdgeShardReader
 */

import { HiddenEdgeRecord, type HiddenEdgeEnd } from '../../artifacts/HiddenEdgeRecord.ts';
import { NODE_LIFECYCLE_SHARD_SCHEMA_VERSION } from '../../artifacts/NodeLifecycleShard.ts';
import type CodecValue from '../../types/codec/CodecValue.ts';
import computeShardKey from '../../utils/shardKey.ts';
import {
  isCodecRecord, malformed, requireArray, requireString, requireTuple, validated,
} from './LifecycleShardFields.ts';

const HIDDEN_EDGE_SHARD_PATH = /^life_hidden_[0-9a-f]{2}\.cbor$/u;
const ENVELOPE_KEYS = 'entries,schemaVersion';
const PAIR_FIELDS = 2;

/** Bundle member path of the hidden edge shard for one shard key. */
export function hiddenEdgeShardPathForKey(shardKey: string): string {
  return `life_hidden_${shardKey}.cbor`;
}

/** Bundle member path of the hidden edge shard that holds the record of `nodeId`. */
export function hiddenEdgeShardPath(nodeId: string): string {
  return hiddenEdgeShardPathForKey(computeShardKey(nodeId));
}

export function isHiddenEdgeShardPath(path: string): boolean {
  return HIDDEN_EDGE_SHARD_PATH.test(path);
}

/** Decodes one hidden edge shard into its records, keyed by node id. */
export function decodeHiddenEdgeShard(decoded: CodecValue, path: string): ReadonlyMap<string, HiddenEdgeRecord> {
  const records = new Map<string, HiddenEdgeRecord>();
  let previous: string | null = null;
  for (const entry of requireEntries(decoded, path)) {
    const record = decodeRecord(entry, path);
    if ((previous !== null && previous >= record.nodeId) || hiddenEdgeShardPath(record.nodeId) !== path) {
      throw malformed(path, 'records must be ascending by node id and routed to this shard');
    }
    records.set(record.nodeId, record);
    previous = record.nodeId;
  }
  return records;
}

function requireEntries(decoded: CodecValue, path: string): readonly CodecValue[] {
  if (!isCodecRecord(decoded) || Object.keys(decoded).sort().join(',') !== ENVELOPE_KEYS
    || decoded['schemaVersion'] !== NODE_LIFECYCLE_SHARD_SCHEMA_VERSION) {
    throw malformed(path, 'invalid schema envelope');
  }
  return requireArray(decoded['entries'], path);
}

function decodeRecord(entry: CodecValue, path: string): HiddenEdgeRecord {
  const [node, edges] = requireTuple(entry, PAIR_FIELDS, path);
  const nodeId = requireString(node, path);
  if (edges === null) {
    return validated(path, () => new HiddenEdgeRecord({ nodeId, edges: null }));
  }
  const [out, incoming] = requireTuple(edges, PAIR_FIELDS, path);
  const decodedEdges = { out: decodeEnds(out, path), in: decodeEnds(incoming, path) };
  return validated(path, () => new HiddenEdgeRecord({ nodeId, edges: decodedEdges }));
}

function decodeEnds(value: CodecValue | undefined, path: string): readonly HiddenEdgeEnd[] {
  return requireArray(value, path).map((end) => {
    const [neighborId, label] = requireTuple(end, PAIR_FIELDS, path);
    return [requireString(neighborId, path), requireString(label, path)];
  });
}
