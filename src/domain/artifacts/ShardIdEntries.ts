import WarpError from '../errors/WarpError.ts';
import type CodecValue from '../types/codec/CodecValue.ts';

/** An index id table: one `[name, id]` entry for each node or label. */
export type ShardIdEntries = Array<[string, number]>;

function isShardId(value: CodecValue): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isIdEntry(value: CodecValue): value is [string, number] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && isShardId(value[1]);
}

function isIdEntries(value: CodecValue): value is ShardIdEntries {
  return Array.isArray(value) && value.every(isIdEntry);
}

/**
 * Returns an index id table when every entry is a name with a non-negative
 * safe integer id. The table is returned as it is; nothing is copied.
 */
export default function requireShardIdEntries(value: CodecValue, field: string): ShardIdEntries {
  if (isIdEntries(value)) {
    return value;
  }
  throw new WarpError(`${field} must be a list of [name, id] entries`, 'E_INVALID_SHARD');
}
