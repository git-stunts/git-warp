import GraphOrdinal from '../../src/domain/retained/GraphOrdinal.ts';
import SelectionGeometry from '../../src/domain/retained/SelectionGeometry.ts';
import OrdinalChunk from '../../src/domain/retained/OrdinalChunk.ts';
import SelectionDirectoryRoute from '../../src/domain/retained/SelectionDirectoryRoute.ts';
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

/** Full reconstruction oracle for the writes of a directory that only gains occupied chunks. */
export function referenceDirectoryWrites(before: readonly OrdinalChunk[], after: readonly OrdinalChunk[]): number {
  const old = referenceViewRecords(before);
  const next = referenceViewRecords(after);
  return [...next].filter(([path, record]) => old.get(path) !== record).length;
}

function referenceViewRecords(chunks: readonly OrdinalChunk[]): Map<string, string> {
  const records = new Map<string, string>();
  if (chunks.length > 0) {
    for (const order of ['hash', 'ordinal'] as const) {
      const routes = chunks.map((chunk) => SelectionDirectoryRoute.of(chunk, order)).sort();
      reconstruct(order, routes, records);
    }
  }
  return records;
}

function reconstruct(key: string, routes: readonly string[], records: Map<string, string>): void {
  if (routes.length <= SelectionDirectoryLayout.CURRENT.bucketCapacity) {
    records.set(key, routes.join('/'));
    return;
  }
  const first = routes[0] ?? '';
  const last = routes[routes.length - 1] ?? '';
  const depth = firstDifference(first, last);
  const prefix = first.slice(0, depth);
  const children = ['0', '1', '2', '3'].filter((digit) => routes.some((route) => route[depth] === digit));
  records.set(key, `branch:${prefix}:${children.map((digit) => routes.filter((route) => route[depth] === digit).length).join(',')}:${children.join('')}`);
  for (const digit of children) {
    const child = prefix + digit;
    reconstruct(`${key.split('/')[0] ?? ''}/${child}`, routes.filter((route) => route.startsWith(child)), records);
  }
}

function firstDifference(left: string, right: string): number {
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) {
      return i;
    }
  }
  throw new RangeError('fixture identities must be distinct');
}

/** A fixture chunk at a writer's counter. */
export function chunkOf(writerId: string, counter = 1, kind: 'node' | 'edge' = 'node'): OrdinalChunk {
  return OrdinalChunk.of(new GraphOrdinal({ kind, writerId, counter }), SelectionGeometry.chunks());
}

/** A fixture entry with block zero live unless given another mask. */
export function entryOfChunk(chunk: OrdinalChunk, liveBlocks = 1n): SelectionDirectoryEntry {
  return new SelectionDirectoryEntry({ chunk, liveBlocks });
}

/** A fixture writer key ordered by its numeric position. */
export const writerAt = (index: number): string => `w_${index.toString(32).padStart(26, '0')}`;
