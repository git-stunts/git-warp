import ConeRecordError from '../errors/ConeRecordError.ts';
import { compareStrings } from '../utils/StringComparison.ts';
import EdgePostingAddress from './EdgePostingAddress.ts';
import EdgePostingEntry from './EdgePostingEntry.ts';
import EdgePostingRoute from './EdgePostingRoute.ts';

/** A nonempty bounded run of the edges of one posting list under one route prefix, in edge key order. */
export default class EdgePostingBucket {
  readonly address: EdgePostingAddress;
  readonly entries: readonly EdgePostingEntry[];

  constructor(address: EdgePostingAddress, entries: readonly EdgePostingEntry[]) {
    if (!(address instanceof EdgePostingAddress) || !fits(entries, address.capacity)) {
      throw new ConeRecordError('Edge posting bucket entry count is outside its capacity', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    if (!entries.every((entry, position) => belongs(address, entry) && follows(entry, entries[position - 1]))) {
      throw new ConeRecordError('Edge posting bucket has an invalid or out-of-order entry', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    this.address = address;
    this.entries = Object.freeze([...entries]);
    Object.freeze(this);
  }

  /** How many edges the bucket names, live or not. */
  get entryCount(): number {
    return this.entries.length;
  }

  /** How many of the named edges are alive. */
  get liveCount(): number {
    return this.entries.filter((entry) => entry.live).length;
  }

  key(): ReturnType<EdgePostingAddress['key']> {
    return this.address.key();
  }

  equals(other: EdgePostingBucket): boolean {
    return this.entries.length === other.entries.length
      && this.entries.every((entry, position) => other.entries[position]?.equals(entry) === true);
  }
}

function fits(entries: readonly EdgePostingEntry[], capacity: number): boolean {
  return Array.isArray(entries) && entries.length >= 1 && entries.length <= capacity;
}

function belongs(address: EdgePostingAddress, entry: EdgePostingEntry): boolean {
  return entry instanceof EdgePostingEntry && address.list.holds(entry.edgeKey)
    && EdgePostingRoute.of(address.list, entry.edgeKey).startsWith(address.path);
}

function follows(entry: EdgePostingEntry, previous: EdgePostingEntry | undefined): boolean {
  return previous === undefined || compareStrings(previous.edgeKey, entry.edgeKey) < 0;
}
