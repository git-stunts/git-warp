import { FIELD_SEPARATOR } from '../../src/domain/services/KeyCodec.ts';
import RouteKey from '../../src/domain/orset/route/RouteKey.ts';
import GraphOrdinal from '../../src/domain/retained/GraphOrdinal.ts';
import OrdinalChunk from '../../src/domain/retained/OrdinalChunk.ts';
import SelectionDirectoryEntry from '../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLeaf from '../../src/domain/retained/SelectionDirectoryLeaf.ts';
import SelectionDirectoryRoot from '../../src/domain/retained/SelectionDirectoryRoot.ts';
import SelectionIndex from '../../src/domain/retained/SelectionIndex.ts';
import type { ConeDotSet } from '../../src/domain/services/cone/ConeRecordKey.ts';
import SelectionGeometry from '../../src/domain/retained/SelectionGeometry.ts';
import { SELECTION_LEAF_BOUNDARY_BITS } from '../../src/domain/retained/SelectionLeafBoundary.ts';

const V1 = SelectionGeometry.chunks();

/** The chunk of `writerId`'s dot `counter` of `kind`. */
export function chunkOf(writerId: string, counter = 1, kind: 'node' | 'edge' = 'node'): OrdinalChunk {
  return OrdinalChunk.of(new GraphOrdinal({ kind, writerId, counter }), V1);
}

/** An entry of `chunk` whose block 0 has a member. */
export function entryOfChunk(chunk: OrdinalChunk, liveBlocks = 1n): SelectionDirectoryEntry {
  return new SelectionDirectoryEntry({ chunk, liveBlocks });
}

/**
 * The oracle of the leaf boundary, written apart from the code it checks:
 * the leading boundary bits of the BLAKE3 route of the chunk's identity are zero.
 */
export function endsLeaf(chunk: OrdinalChunk): boolean {
  const identity = ['selection-leaf-boundary', chunk.segment.kind, chunk.segment.writerId, String(chunk.segment.index), String(chunk.index)];
  const { bytes } = RouteKey.fromElement(identity.join(FIELD_SEPARATOR));
  // A route key always has 32 bytes, so its first byte exists.
  const first = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint8(0);
  return first >> (8 - SELECTION_LEAF_BOUNDARY_BITS) === 0;
}

/** A writer id of the generated form that sorts at `index`. */
export const writerAt = (index: number): string => `w_${index.toString(32).padStart(26, '0')}`;

/** The first `count` chunks (each the first chunk of a generated writer, ascending) that do, or do not, end a leaf. */
export function leafChunks(count: number, boundary: 'boundary' | 'interior', kind: 'node' | 'edge' = 'node'): OrdinalChunk[] {
  const found: OrdinalChunk[] = [];
  for (let index = 0; found.length < count; index += 1) {
    const chunk = chunkOf(writerAt(index), 1, kind);
    if (endsLeaf(chunk) === (boundary === 'boundary')) {
      found.push(chunk);
    }
  }
  return found;
}

/**
 * The reference directory of an entry set, built from scratch with the
 * oracle boundary: the entries sorted and cut after each boundary chunk,
 * each piece a leaf keyed by its end, the rest the tail, and a root of the
 * ends when there is one. An empty set has no record. A fold's records must
 * equal this whatever order the entries arrived in (#1292).
 */
export function referenceDirectory(
  index: SelectionIndex, set: ConeDotSet, entries: readonly SelectionDirectoryEntry[],
): Array<SelectionDirectoryLeaf | SelectionDirectoryRoot> {
  if (entries.length === 0) {
    return [];
  }
  const sorted = [...entries].sort((left, right) => left.chunk.compare(right.chunk));
  const ends = sorted.filter((entry) => endsLeaf(entry.chunk)).map((entry) => entry.chunk);
  const rooted = ends.length > 0;
  const records: Array<SelectionDirectoryLeaf | SelectionDirectoryRoot> = rooted ? [new SelectionDirectoryRoot({ index, set, ends })] : [];
  let run: SelectionDirectoryEntry[] = [];
  for (const entry of sorted) {
    run.push(entry);
    if (endsLeaf(entry.chunk)) {
      records.push(new SelectionDirectoryLeaf({ index, set, end: entry.chunk, rooted, entries: run }));
      run = [];
    }
  }
  records.push(new SelectionDirectoryLeaf({ index, set, end: null, rooted, entries: run }));
  return records;
}

const SEGMENT_CAPACITY = 2 ** 32;
const CHUNK_SPAN = 65_536;
/** Chunk indexes with three-byte CBOR integers, so every end of one writer and one-byte segment encodes to the same size. */
const FIRST_WIDE_CHUNK = 256;
const LAST_ONE_BYTE_SEGMENT = 23;

/** The dot counter of `writerId` whose ordinal lies in segment `segment`, chunk `index`: the gapped counter that opens that chunk. */
export function counterOfChunk(segment: number, index: number): number {
  return segment * SEGMENT_CAPACITY + index * CHUNK_SPAN + 1;
}

/**
 * The first `count` chunks of one writer, ascending, that do (or do not)
 * end a leaf, taken from segments 0 to 23 and chunk indexes 256 and up, so
 * every one encodes to the same number of bytes. A writer reaches each one
 * with one gapped dot counter (`counterOfChunk`).
 */
export function writerChunks(writerId: string, count: number, boundary: 'boundary' | 'interior', kind: 'node' | 'edge' = 'node'): OrdinalChunk[] {
  const found: OrdinalChunk[] = [];
  for (let segment = 0; segment <= LAST_ONE_BYTE_SEGMENT && found.length < count; segment += 1) {
    for (let index = FIRST_WIDE_CHUNK; index < CHUNK_SPAN && found.length < count; index += 1) {
      const chunk = chunkOf(writerId, counterOfChunk(segment, index), kind);
      if (endsLeaf(chunk) === (boundary === 'boundary')) {
        found.push(chunk);
      }
    }
  }
  return found;
}

/** True when two directory records have the same class and contents. */
function sameRecord(left: SelectionDirectoryLeaf | SelectionDirectoryRoot, right: SelectionDirectoryLeaf | SelectionDirectoryRoot | undefined): boolean {
  if (left instanceof SelectionDirectoryLeaf) {
    return right instanceof SelectionDirectoryLeaf && right.equals(left);
  }
  return right instanceof SelectionDirectoryRoot && right.equals(left);
}

/**
 * The records a fold must write to move a directory from the chunks
 * `before` to the chunks `after`, each with block 0 marked: the records of
 * the reference directory of `after` that are new or differ.
 */
export function referenceWrites(before: readonly OrdinalChunk[], after: readonly OrdinalChunk[]): number {
  const directory = (chunks: readonly OrdinalChunk[]): Array<SelectionDirectoryLeaf | SelectionDirectoryRoot> =>
    referenceDirectory(SelectionIndex.liveness(), chunks[0]?.segment.kind ?? 'node', chunks.map((chunk) => entryOfChunk(chunk)));
  const stored = new Map(directory(before).map((record) => [record.key().toString(), record]));
  return directory(after).filter((record) => !sameRecord(record, stored.get(record.key().toString()))).length;
}
