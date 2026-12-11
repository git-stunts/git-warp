import ConeRecordError from '../errors/ConeRecordError.ts';
import SelectionDirectoryAddress from './SelectionDirectoryAddress.ts';
import SelectionDirectoryEntry from './SelectionDirectoryEntry.ts';
import SelectionDirectoryRoute from './SelectionDirectoryRoute.ts';

/** A nonempty bounded run of distinct chunk identities under one route prefix. */
export default class SelectionDirectoryBucket {
  readonly address: SelectionDirectoryAddress;
  readonly entries: readonly SelectionDirectoryEntry[];

  constructor(address: SelectionDirectoryAddress, entries: readonly SelectionDirectoryEntry[]) {
    if (!(address instanceof SelectionDirectoryAddress) || !fits(address, entries)) {
      throw new ConeRecordError('Selection directory bucket entry count is outside its capacity', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    if (!entries.every((entry, position) => validEntry(address, entry) && follows(entry, entries[position - 1]))) {
      throw new ConeRecordError('Selection directory bucket has an invalid or out-of-order entry', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    this.address = address;
    this.entries = Object.freeze([...entries]);
    Object.freeze(this);
  }

  get chunkCount(): number {
    return this.entries.length;
  }

  key(): ReturnType<SelectionDirectoryAddress['key']> {
    return this.address.key();
  }

  equals(other: SelectionDirectoryBucket): boolean {
    return this.entries.length === other.entries.length
      && this.entries.every((entry, position) => other.entries[position]?.equals(entry) === true);
  }
}

function fits(address: SelectionDirectoryAddress, entries: readonly SelectionDirectoryEntry[]): boolean {
  return entries.length >= 1 && entries.length <= address.capacity;
}

function validEntry(address: SelectionDirectoryAddress, entry: SelectionDirectoryEntry): boolean {
  return entry instanceof SelectionDirectoryEntry && entry.chunk.segment.kind === address.set
    && (address.order === 'hash' || entry.liveBlocks === 0n)
    && SelectionDirectoryRoute.of(entry.chunk, address.order).startsWith(address.path);
}

function follows(entry: SelectionDirectoryEntry, previous: SelectionDirectoryEntry | undefined): boolean {
  return previous === undefined || previous.chunk.compare(entry.chunk) < 0;
}
