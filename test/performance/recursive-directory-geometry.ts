// SPIKE #1344: geometry model of the add-only route hash trie: radix (bits
// per level) and bucket capacity against cardinality. A bucket costs the
// encoding of its entries at the root path plus one byte per path digit; a
// branch costs a branch record plus one byte per digit. Writer ids are the
// generated 28-character form; 4,096 writers, dense counters.
//   bash scripts/run-in-docker.sh node --max-old-space-size=12288 test/performance/recursive-directory-geometry.ts <entries...>
import process from 'node:process';
import { LIVENESS_INDEX } from '../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalChunk from '../../src/domain/retained/OrdinalChunk.ts';
import OrdinalSegment from '../../src/domain/retained/OrdinalSegment.ts';
import SelectionDirectoryBranch from '../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryEntry from '../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionGeometry from '../../src/domain/retained/SelectionGeometry.ts';
import ConeRecordCborCodec from '../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../src/infrastructure/codecs/CborCodec.ts';
import { blake3 } from '@noble/hashes/blake3.js';

const codec = new ConeRecordCborCodec(new CborCodec());
const V1 = SelectionGeometry.chunks();
const writerAt = (index: number): string => `w_${index.toString(32).padStart(26, '0')}`;
const BRANCH_BYTES = codec.encode(new SelectionDirectoryBranch({ index: LIVENESS_INDEX, set: 'node', path: '', children: 0xffff })).byteLength;

type Item = { readonly entry: SelectionDirectoryEntry; readonly bits: Uint8Array; readonly bytes: number };

function bitsAt(route: Uint8Array, depth: number, width: number): number {
  let value = 0;
  for (let bit = depth * width; bit < (depth + 1) * width; bit += 1) {
    value = (value << 1) | ((route[bit >> 3] ?? 0) >> (7 - (bit & 7)) & 1);
  }
  return value;
}

/** The cost of one entry inside a bucket: the bucket of that one entry less an empty bucket's framing, measured once per writer length. */
const ENTRY_BYTES = (() => {
  const one = (count: number): number => codec.encode(new SelectionDirectoryBucket({
    index: LIVENESS_INDEX, set: 'node', path: '',
    entries: Array.from({ length: count }, (_u, n) => new SelectionDirectoryEntry({ chunk: chunkOf(n), liveBlocks: 1n })),
  })).byteLength;
  return { frame: 2 * one(1) - one(2), entry: one(2) - one(1) };
})();

function chunkOf(n: number): OrdinalChunk {
  return new OrdinalChunk({ segment: new OrdinalSegment({ kind: 'node', writerId: writerAt(n % 4_096), index: 0 }), index: Math.floor(n / 4_096), geometry: V1 });
}

type Node = { depth: number; count: number; bytes: number; leaf: boolean };

function build(items: readonly Item[], width: number, capacity: number): Node[] {
  const nodes: Node[] = [];
  const visit = (under: readonly Item[], depth: number): void => {
    if (under.length <= capacity || depth * width >= 256) {
      nodes.push({ depth, count: under.length, leaf: true, bytes: ENTRY_BYTES.frame + under.length * ENTRY_BYTES.entry + depth });
      return;
    }
    nodes.push({ depth, count: under.length, leaf: false, bytes: BRANCH_BYTES + depth });
    const groups = new Map<number, Item[]>();
    for (const item of under) {
      const key = bitsAt(item.bits, depth, width);
      const group = groups.get(key) ?? [];
      group.push(item);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      visit(group, depth + 1);
    }
  };
  visit(items, 0);
  return nodes;
}

const counts = process.argv.slice(2).map((value) => Number.parseInt(value, 10));
for (const count of counts) {
  const items: Item[] = Array.from({ length: count }, (_u, n) => {
    const chunk = chunkOf(n);
    const identity = ['selection-directory-route', 'node', chunk.segment.writerId, '0', String(chunk.index)].join('\0');
    return { entry: new SelectionDirectoryEntry({ chunk, liveBlocks: 1n }), bits: blake3(new TextEncoder().encode(identity)), bytes: ENTRY_BYTES.entry };
  });
  for (const width of [2, 3, 4]) {
    for (const capacity of [16, 32, 64]) {
      const nodes = build(items, width, capacity);
      const leaves = nodes.filter((node) => node.leaf);
      // A random entry's path: weight each leaf by its entries.
      const levels = leaves.reduce((sum, leaf) => sum + leaf.count * (leaf.depth + 1), 0) / count;
      const writeBytes = leaves.reduce((sum, leaf) => sum + leaf.count * leaf.bytes, 0) / count;
      const branchBytesOnPath = levels - 1;
      process.stdout.write(`${JSON.stringify({
        entries: count, radix: 2 ** width, capacity, records: nodes.length, bytes: nodes.reduce((sum, node) => sum + node.bytes, 0),
        meanBucket: +(count / leaves.length).toFixed(1), meanLevels: +levels.toFixed(2), maxLevels: leaves.reduce((most, leaf) => Math.max(most, leaf.depth + 1), 0),
        maskWriteBytes: Math.round(writeBytes), pointReadBytes: Math.round(writeBytes + branchBytesOnPath * (BRANCH_BYTES + levels)),
      })}\n`);
    }
  }
}
