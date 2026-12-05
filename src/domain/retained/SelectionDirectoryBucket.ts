import ConeRecordError from '../errors/ConeRecordError.ts';
import SelectionDirectoryAddress from './SelectionDirectoryAddress.ts';
import SelectionDirectoryEntry from './SelectionDirectoryEntry.ts';
import SelectionDirectoryRoute from './SelectionDirectoryRoute.ts';

/** A nonempty bounded run of distinct chunk identities under one route prefix. */
export default class SelectionDirectoryBucket {
  readonly address: SelectionDirectoryAddress;
  readonly entries: readonly SelectionDirectoryEntry[];

  constructor(address: SelectionDirectoryAddress, entries: readonly SelectionDirectoryEntry[]) {
    if (!(address instanceof SelectionDirectoryAddress) || entries.length === 0 || entries.length > address.capacity) {
      throw new ConeRecordError('Selection directory bucket entry count is outside its capacity', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    let previous: SelectionDirectoryEntry | undefined;
    for (const entry of entries) {
      if (!(entry instanceof SelectionDirectoryEntry) || entry.chunk.segment.kind !== address.set
        || (address.order === 'ordinal' && entry.liveBlocks !== 0n)
        || !SelectionDirectoryRoute.of(entry.chunk, address.order).startsWith(address.path)
        || (previous !== undefined && previous.chunk.compare(entry.chunk) >= 0)) {
        throw new ConeRecordError('Selection directory bucket has an invalid or out-of-order entry', { code: 'E_CONE_RECORD_CORRUPT' });
      }
      previous = entry;
    }
    this.address = address;
    this.entries = Object.freeze([...entries]);
    Object.freeze(this);
  }

  key(): ReturnType<SelectionDirectoryAddress['key']> {
    return this.address.key();
  }

  equals(other: SelectionDirectoryBucket): boolean {
    return this.entries.length === other.entries.length
      && this.entries.every((entry, position) => other.entries[position]?.equals(entry) === true);
  }
}
