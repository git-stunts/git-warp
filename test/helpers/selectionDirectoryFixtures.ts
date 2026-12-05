import SelectionDirectoryAddress from '../../src/domain/retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBucket from '../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryEntry from '../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLayout from '../../src/domain/retained/SelectionDirectoryLayout.ts';
import type { ConeSelectionDirectoryAddress } from '../../src/domain/services/cone/ConeRecordKey.ts';

export function directoryRoots(directory: ConeSelectionDirectoryAddress): [SelectionDirectoryAddress, SelectionDirectoryAddress] {
  return [
    SelectionDirectoryAddress.root(directory, SelectionDirectoryLayout.CURRENT, 'hash'),
    SelectionDirectoryAddress.root(directory, SelectionDirectoryLayout.CURRENT, 'ordinal'),
  ];
}

/** Direct fixtures for directories that fit in their two root buckets. */
export function oneBucketDirectory(directory: ConeSelectionDirectoryAddress, entries: readonly SelectionDirectoryEntry[]): SelectionDirectoryBucket[] {
  if (entries.length === 0) {
    return [];
  }
  const [hash, ordered] = directoryRoots(directory);
  return [
    new SelectionDirectoryBucket(hash, entries),
    new SelectionDirectoryBucket(ordered, entries.map(({ chunk }) => new SelectionDirectoryEntry({ chunk, liveBlocks: 0n }))),
  ];
}
