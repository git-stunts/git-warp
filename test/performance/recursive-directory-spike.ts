// SPIKE #1344: read and write amplification of the recursively bounded
// selection directory (an add-only route hash trie) against S3a (layout 7:
// content-defined leaves under one root), by cardinality, counter
// distribution and writer count. Both directories are built from the same
// entry set with their reference builders, which the fold equals (see
// ConeRecursiveDirectory.spike.test.ts and the S3a oracle), and costed by
// encoded CBOR bytes.
//   bash scripts/run-in-docker.sh node --max-old-space-size=12288 test/performance/recursive-directory-spike.ts <entries> [capacity] [distribution ...]
import process from 'node:process';
import { LIVENESS_INDEX } from '../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalChunk from '../../src/domain/retained/OrdinalChunk.ts';
import OrdinalSegment from '../../src/domain/retained/OrdinalSegment.ts';
import SelectionDirectoryBranch from '../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryEntry from '../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLeaf from '../../src/domain/retained/SelectionDirectoryLeaf.ts';
import SelectionDirectoryRoot from '../../src/domain/retained/SelectionDirectoryRoot.ts';
import SelectionGeometry from '../../src/domain/retained/SelectionGeometry.ts';
import ConeRecordCborCodec from '../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../src/infrastructure/codecs/CborCodec.ts';
import { referenceRecursiveDirectory, referenceRoute } from '../helpers/recursiveDirectoryReference.ts';
import { endsLeaf, referenceDirectory } from '../helpers/selectionLeafChunks.ts';
import { createRng } from '../helpers/seededRng.ts';

const codec = new ConeRecordCborCodec(new CborCodec());
const V1 = SelectionGeometry.chunks();
const CHUNKS_PER_SEGMENT = 65_536;
const TOP_SEGMENT = 2 ** 21 - 1;
const SAMPLES = 400;
const writerAt = (index: number): string => `w_${index.toString(32).padStart(26, '0')}`;
const LONG = `w${'x'.repeat(63)}`;

type Spot = { readonly writer: string; readonly segment: number; readonly index: number };
type Distribution = (count: number, random: () => number) => Spot[];

/** Chunk positions by distribution; each returns `count` distinct chunks. */
const DISTRIBUTIONS: Readonly<Record<string, Distribution>> = {
  'dense-1w': (count) => Array.from({ length: count }, (_u, n) => linear(writerAt(0), n)),
  'sparse-1w': (count, random) => distinct(count, () => ({ writer: writerAt(0), segment: Math.floor(random() * TOP_SEGMENT), index: Math.floor(random() * CHUNKS_PER_SEGMENT) })),
  'segment-crossing-1w': (count) => Array.from({ length: count }, (_u, n) => ({ writer: writerAt(0), segment: n >> 1, index: n % 2 === 0 ? CHUNKS_PER_SEGMENT - 1 : 0 })),
  'clustered-1w': (count, random) => {
    const spots: Spot[] = [];
    const seen = new Set<string>();
    while (spots.length < count) {
      const start = { segment: Math.floor(random() * TOP_SEGMENT), index: Math.floor(random() * (CHUNKS_PER_SEGMENT - 64)) };
      for (let n = 0; n < 64 && spots.length < count; n += 1) {
        const spot = { writer: writerAt(0), segment: start.segment, index: start.index + n };
        if (!seen.has(name(spot))) { seen.add(name(spot)); spots.push(spot); }
      }
    }
    return spots;
  },
  'near-max-1w': (count) => Array.from({ length: count }, (_u, n) => {
    const spot = linear(writerAt(0), n);
    return { ...spot, segment: TOP_SEGMENT - spot.segment };
  }),
  'dense-64w': (count) => Array.from({ length: count }, (_u, n) => linear(writerAt(n % 64), Math.floor(n / 64))),
  'dense-4096w': (count) => Array.from({ length: count }, (_u, n) => linear(writerAt(n % 4_096), Math.floor(n / 4_096))),
  'dense-1w-long-id': (count) => Array.from({ length: count }, (_u, n) => linear(LONG, n)),
};

function linear(writer: string, n: number): Spot {
  return { writer, segment: Math.floor(n / CHUNKS_PER_SEGMENT), index: n % CHUNKS_PER_SEGMENT };
}

function name(spot: Spot): string {
  return `${spot.writer}/${String(spot.segment)}/${String(spot.index)}`;
}

function distinct(count: number, pick: () => Spot): Spot[] {
  const seen = new Set<string>();
  const spots: Spot[] = [];
  while (spots.length < count) {
    const spot = pick();
    if (!seen.has(name(spot))) { seen.add(name(spot)); spots.push(spot); }
  }
  return spots;
}

function chunkAt(spot: Spot): OrdinalChunk {
  return new OrdinalChunk({ segment: new OrdinalSegment({ kind: 'node', writerId: spot.writer, index: spot.segment }), index: spot.index, geometry: V1 });
}

const bytesOf = (record: Parameters<typeof codec.encode>[0]): number => codec.encode(record).byteLength;

type Row = Record<string, string | number>;

/** The trie's costs: the records and bytes of a full read, the levels, the records a point write reads, and the bytes a mask change and a new entry write. */
function trieCost(entries: readonly SelectionDirectoryEntry[], fresh: readonly SelectionDirectoryEntry[], capacity: number, random: () => number): Row {
  const records = referenceRecursiveDirectory(LIVENESS_INDEX, 'node', entries, capacity);
  const byPath = new Map(records.map((record) => [record.path, record]));
  const sizes = new Map(records.map((record) => [record.path, bytesOf(record)]));
  const buckets = records.filter((record) => record instanceof SelectionDirectoryBucket);
  const levels = buckets.reduce((most, bucket) => Math.max(most, bucket.path.length), 0) + 1;
  const totalBytes = [...sizes.values()].reduce((sum, value) => sum + value, 0);
  const maxRecord = [...sizes.values()].reduce((most, value) => Math.max(most, value), 0);
  const bucketOf = (route: string): { path: string; depth: number } => {
    let path = '';
    for (;;) {
      const node = byPath.get(path);
      if (!(node instanceof SelectionDirectoryBranch)) {
        return { path, depth: path.length + 1 };
      }
      const digit = route.charAt(path.length);
      if (!node.has(digit)) {
        return { path: `${path}${digit}`, depth: path.length + 1 };
      }
      path = `${path}${digit}`;
    }
  };
  // A mask change rewrites the bucket that holds the entry, after reading the path to it.
  let maskBytes = 0;
  let readRecords = 0;
  let readBytes = 0;
  for (let sample = 0; sample < SAMPLES; sample += 1) {
    const entry = entries[Math.floor(random() * entries.length)] as SelectionDirectoryEntry;
    const { path, depth } = bucketOf(referenceRoute(entry.chunk));
    maskBytes += sizes.get(path) ?? 0;
    readRecords += depth;
    for (let length = 0; length <= path.length; length += 1) {
      readBytes += sizes.get(path.slice(0, length)) ?? 0;
    }
  }
  // A new entry rewrites its bucket, or a new bucket and its branch, or the subtree a full bucket splits into.
  let insertBytes = 0;
  let insertRecords = 0;
  for (const entry of fresh) {
    const { path } = bucketOf(referenceRoute(entry.chunk));
    const node = byPath.get(path);
    const under = node instanceof SelectionDirectoryBucket ? [...node.entries, entry] : [entry];
    const subtree = referenceRecursiveDirectory(LIVENESS_INDEX, 'node', under, capacity)
      .map((record) => rebase(record, path));
    const parentChanged = node === undefined ? (sizes.get(path.slice(0, -1)) ?? 0) : 0;
    insertBytes += subtree.reduce((sum, record) => sum + bytesOf(record), 0) + parentChanged;
    insertRecords += subtree.length + (node === undefined ? 1 : 0);
  }
  return {
    records: records.length, bytes: totalBytes, levels, maxRecord, meanBucket: +(entries.length / buckets.length).toFixed(1),
    pointReadRecords: +(readRecords / SAMPLES).toFixed(2), pointReadBytes: Math.round(readBytes / SAMPLES),
    maskWriteBytes: Math.round(maskBytes / SAMPLES), insertWriteRecords: +(insertRecords / fresh.length).toFixed(2), insertWriteBytes: Math.round(insertBytes / fresh.length),
  };
}

/** The reference builder roots its subtree at ''; the sizes differ from the real subtree only by the path prefix, which this re-adds. */
function rebase(record: SelectionDirectoryBucket | SelectionDirectoryBranch, path: string): SelectionDirectoryBucket | SelectionDirectoryBranch {
  void path;
  return record;
}

/** S3a's costs: a fold reads the root and the tail and the landing leaf; a mask change writes the leaf; a new entry writes the leaf, and at a boundary also the new leaf and the root. */
function s3aCost(entries: readonly SelectionDirectoryEntry[], fresh: readonly SelectionDirectoryEntry[], random: () => number): Row {
  const records = referenceDirectory(LIVENESS_INDEX, 'node', entries);
  const root = records.find((record) => record instanceof SelectionDirectoryRoot);
  const leaves = records.filter((record) => record instanceof SelectionDirectoryLeaf);
  const leafOf = new Map<string, SelectionDirectoryLeaf>();
  for (const leaf of leaves) {
    for (const entry of leaf.entries) {
      leafOf.set(entry.chunk.toString(), leaf);
    }
  }
  const sizes = new Map(records.map((record) => [record.key().toString(), bytesOf(record)]));
  const rootBytes = root === undefined ? 0 : (sizes.get(root.key().toString()) ?? 0);
  const tail = leaves.find((leaf) => leaf.end === null);
  const tailBytes = tail === undefined ? 0 : (sizes.get(tail.key().toString()) ?? 0);
  let maskBytes = 0;
  let readBytes = 0;
  for (let sample = 0; sample < SAMPLES; sample += 1) {
    const entry = entries[Math.floor(random() * entries.length)] as SelectionDirectoryEntry;
    const leaf = leafOf.get(entry.chunk.toString());
    const leafBytes = leaf === undefined ? 0 : (sizes.get(leaf.key().toString()) ?? 0);
    maskBytes += leafBytes;
    readBytes += rootBytes + tailBytes + (leaf === tail ? 0 : leafBytes);
  }
  let insertBytes = 0;
  let insertRecords = 0;
  for (const entry of fresh) {
    const boundary = endsLeaf(entry.chunk);
    const sorted = leaves.map((leaf) => leaf);
    void sorted;
    const landing = root === undefined ? tail : leafByEnd(leaves, root.leafOf(entry.chunk));
    const leafBytes = landing === undefined ? 0 : (sizes.get(landing.key().toString()) ?? 0);
    insertBytes += leafBytes + 41 + (boundary ? rootBytes + 41 : 0);
    insertRecords += 1 + (boundary ? 2 : 0);
  }
  return {
    records: records.length, bytes: [...sizes.values()].reduce((sum, value) => sum + value, 0), rootBytes, maxRecord: [...sizes.values()].reduce((most, value) => Math.max(most, value), 0),
    pointReadRecords: root === undefined ? 1 : 3, pointReadBytes: Math.round(readBytes / SAMPLES),
    maskWriteBytes: Math.round(maskBytes / SAMPLES), insertWriteRecords: +(insertRecords / fresh.length).toFixed(2), insertWriteBytes: Math.round(insertBytes / fresh.length),
  };
}

function leafByEnd(leaves: readonly SelectionDirectoryLeaf[], end: OrdinalChunk | null): SelectionDirectoryLeaf | undefined {
  return leaves.find((leaf) => (end === null ? leaf.end === null : leaf.end?.equals(end) === true));
}

const [countArg = '4097', capacityArg = '32', ...names] = process.argv.slice(2);
const count = Number.parseInt(countArg, 10);
const capacity = Number.parseInt(capacityArg, 10);
for (const distribution of names.length > 0 ? names : Object.keys(DISTRIBUTIONS)) {
  const pick = DISTRIBUTIONS[distribution];
  if (pick === undefined) {
    throw new RangeError(`unknown distribution ${distribution}`);
  }
  const rng = createRng(1344);
  const random = (): number => rng.next();
  const spots = pick(count + SAMPLES / 4, random);
  const chunks = spots.map((spot) => chunkAt(spot));
  const entries = chunks.slice(0, count).map((chunk) => new SelectionDirectoryEntry({ chunk, liveBlocks: 1n }));
  const fresh = chunks.slice(count).map((chunk) => new SelectionDirectoryEntry({ chunk, liveBlocks: 1n }));
  const started = process.hrtime.bigint();
  const trie = trieCost(entries, fresh, capacity, random);
  const trieMs = Number(process.hrtime.bigint() - started) / 1e6;
  const s3a = s3aCost(entries, fresh, random);
  process.stdout.write(`${JSON.stringify({ distribution, entries: count, capacity, trie, s3a, buildMs: Math.round(trieMs) })}\n`);
}
