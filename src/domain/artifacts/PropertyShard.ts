import WarpError from '../errors/WarpError.ts';
import { IndexShard } from './IndexShard.ts';

/** Property index data for a shard. */
export class PropertyShard extends IndexShard {
  readonly entries: Array<[string, Record<string, unknown>]>; // nosemgrep: ts-no-record-string-unknown-outside-adapters -- 0025B; nosemgrep: ts-no-unknown-outside-adapters -- 0025B

  constructor({ shardKey, schemaVersion = 1, entries }: {
    shardKey: string;
    schemaVersion?: number;
    entries: Array<[string, Record<string, unknown>]>; // nosemgrep: ts-no-record-string-unknown-outside-adapters -- 0025B; nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  }) {
    super({ shardKey, schemaVersion });
    this.entries = requirePropertyEntries(entries);
    Object.freeze(this);
  }
}

type PropertyEntries = PropertyShard['entries'];

const RECORD_TAG = '[object Object]';

/** Checks the entry shape only: property values stay opaque here, and none is read. */
function requirePropertyEntries(entries: PropertyEntries): PropertyEntries {
  if (!Array.isArray(entries) || !entries.every(isPropertyEntry)) {
    throw new WarpError('PropertyShard entries must be a list of [nodeId, properties] entries', 'E_INVALID_SHARD');
  }
  return entries;
}

/** A record is a plain or null-prototype object; lists, bytes, dates and maps have other tags. */
function isPropertyEntry(entry: PropertyEntries[number]): boolean {
  return Array.isArray(entry)
    && entry.length === 2
    && typeof entry[0] === 'string'
    && Object.prototype.toString.call(entry[1]) === RECORD_TAG;
}
