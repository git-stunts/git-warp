import { blake3 } from '@noble/hashes/blake3.js';
import type OrdinalChunk from '../../src/domain/retained/OrdinalChunk.ts';
import SelectionDirectoryBranch from '../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../src/domain/retained/SelectionDirectoryBucket.ts';
import type SelectionDirectoryEntry from '../../src/domain/retained/SelectionDirectoryEntry.ts';
import type SelectionIndex from '../../src/domain/retained/SelectionIndex.ts';
import type { ConeDotSet } from '../../src/domain/services/cone/ConeRecordKey.ts';

/** SPIKE #1344: the route oracle, written apart from the layout: BLAKE3 of the NUL-joined chunk identity, as hex. */
export function referenceRoute(chunk: OrdinalChunk): string {
  const identity = ['selection-directory-route', chunk.segment.kind, chunk.segment.writerId, String(chunk.segment.index), String(chunk.index)].join('\0');
  return [...blake3(new TextEncoder().encode(identity))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * SPIKE #1344: the reference recursively bounded directory of an entry set,
 * built from scratch: a bucket while the entries under a path fit the
 * capacity, else a branch over the digits they use. A fold's records must
 * equal this whatever the order, batches and flush splits.
 */
export function referenceRecursiveDirectory(
  index: SelectionIndex, set: ConeDotSet, entries: readonly SelectionDirectoryEntry[], capacity: number,
): Array<SelectionDirectoryBucket | SelectionDirectoryBranch> {
  if (entries.length === 0) {
    return [];
  }
  const routed = entries.map((entry) => ({ entry, route: referenceRoute(entry.chunk) }));
  const out: Array<SelectionDirectoryBucket | SelectionDirectoryBranch> = [];
  const visit = (path: string, under: typeof routed): void => {
    if (under.length <= capacity || path.length >= 64) {
      const sorted = under.map(({ entry }) => entry).sort((left, right) => left.chunk.compare(right.chunk));
      out.push(new SelectionDirectoryBucket({ index, set, path, entries: sorted }));
      return;
    }
    const digits = [...new Set(under.map(({ route }) => route.charAt(path.length)))].sort();
    out.push(new SelectionDirectoryBranch({ index, set, path, children: SelectionDirectoryBranch.maskOf(digits) }));
    for (const digit of digits) {
      visit(`${path}${digit}`, under.filter(({ route }) => route.charAt(path.length) === digit));
    }
  };
  visit('', routed);
  return out;
}
