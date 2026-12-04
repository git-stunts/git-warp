import { describe, expect, it } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalChunk from '../../../../../src/domain/retained/OrdinalChunk.ts';
import SelectionDirectoryBranch from '../../../../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../../../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryEntry from '../../../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryLayout from '../../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import OrdinalSegment from '../../../../../src/domain/retained/OrdinalSegment.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeIngest from '../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeIngestAdvanced from '../../../../../src/domain/services/cone/ConeIngestAdvanced.ts';
import type { ConeRecord } from '../../../../../src/domain/services/cone/ConeRecord.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionDirectory from '../../../../../src/domain/services/cone/ConeSelectionDirectory.ts';
import LaneConeScope from '../../../../../src/domain/services/cone/LaneConeScope.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import ConeRecordCborCodec from '../../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { referenceRecursiveDirectory, referenceRoute } from '../../../../helpers/recursiveDirectoryReference.ts';
import { counterOfChunk, referenceDirectory, writerChunks } from '../../../../helpers/selectionLeafChunks.ts';
import { createRng } from '../../../../helpers/seededRng.ts';

const codec = new ConeRecordCborCodec(new CborCodec());
const LANE = 'events';
const HEAD = ConeBasisHead.forLane(LANE);
const LONG_WRITER = `w${'x'.repeat(63)}`;
const V1 = SelectionGeometry.chunks();
/** The highest segment a safe dot counter reaches: counters below 2^53 lie in segments below 2^21. */
const TOP_SEGMENT = 2 ** 21 - 1;

type DirectoryRecord = SelectionDirectoryBucket | SelectionDirectoryBranch;
const isDirectoryRecord = (record: ConeRecord): record is DirectoryRecord =>
  record instanceof SelectionDirectoryBucket || record instanceof SelectionDirectoryBranch;

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/** Every selection record under `root`, by key, as encoded bytes. */
function planeBytes(store: InMemoryConeRecordStore, root: ConeRoot): Map<string, string> {
  return new Map(store.allRecords(root).filter((record) => record.key().family === 'selection')
    .map((record) => [record.key().toString(), hex(codec.encode(record))] as const).sort(([left], [right]) => (left < right ? -1 : 1)));
}

/** The liveness entries the blocks imply, independent of the directory: each chunk with a block record, its mask the blocks with members. */
function entriesFromBlocks(store: InMemoryConeRecordStore, root: ConeRoot, set: 'node' | 'edge'): SelectionDirectoryEntry[] {
  const masks = new Map<string, { chunk: OrdinalChunk; mask: bigint }>();
  for (const record of store.allRecords(root)) {
    if (record instanceof OrdinalBitmapBlock && record.index.equals(LIVENESS_INDEX) && record.chunk.segment.kind === set) {
      const known = masks.get(record.chunk.toString()) ?? { chunk: record.chunk, mask: 0n };
      known.mask |= record.cardinality > 0 ? 1n << BigInt(record.block) : 0n;
      masks.set(record.chunk.toString(), known);
    }
  }
  return [...masks.values()].map(({ chunk, mask }) => new SelectionDirectoryEntry({ chunk, liveBlocks: mask }));
}

let shas = 0;
function entry(writer: string, lamport: number, ops: PatchOp[]): PatchEntry {
  shas += 1;
  return new PatchEntry({ patch: new Patch({ writer, lamport, context: {}, ops }), sha: shas.toString(16).padStart(40, '0') });
}

/**
 * A history of `writers` writers whose node adds use gapped counters spread
 * over random chunks (some near the integer limit), with removes of their
 * own earlier nodes, so directory masks flip as well as entries arrive.
 */
function gappedHistory(seed: number, writers: number, patchesPerWriter: number): PatchEntry[][] {
  const rng = createRng(seed);
  const random = (): number => rng.next();
  const chains: PatchEntry[][] = [];
  for (let writer = 0; writer < writers; writer += 1) {
    const writerId = `writer-${String(writer)}`;
    const used = new Set<number>();
    const live: Array<{ id: string; dot: string }> = [];
    const chain: PatchEntry[] = [];
    for (let patch = 0; patch < patchesPerWriter; patch += 1) {
      const ops: PatchOp[] = [];
      for (let op = 0; op < 4; op += 1) {
        const segment = random() < 0.2 ? TOP_SEGMENT - Math.floor(random() * 3) : Math.floor(random() * 4);
        const counter = counterOfChunk(segment, Math.floor(random() * 65_536)) + Math.floor(random() * 4) * 1_024;
        if (used.has(counter)) {
          continue;
        }
        used.add(counter);
        const id = `n-${writerId}-${String(counter)}`;
        ops.push(new NodeAdd(id, new Dot(writerId, counter)));
        live.push({ id, dot: Dot.encode(new Dot(writerId, counter)) });
      }
      if (random() < 0.25 && live.length > 4) {
        const victim = live.splice(Math.floor(random() * (live.length - 1)), 1)[0];
        if (victim !== undefined) {
          ops.push(new NodeRemove(victim.id, [victim.dot]));
        }
      }
      chain.push(entry(writerId, patch + 1, ops));
    }
    chains.push(chain);
  }
  return chains;
}

/** A random interleaving that keeps each writer's chain in order. */
function interleaving(chains: readonly PatchEntry[][], seed: number): PatchEntry[] {
  const rng = createRng(seed);
  const random = (): number => rng.next();
  const cursors = chains.map(() => 0);
  const order: PatchEntry[] = [];
  for (;;) {
    const open = chains.flatMap((chain, writer) => ((cursors[writer] ?? 0) < chain.length ? [writer] : []));
    if (open.length === 0) {
      return order;
    }
    const writer = open[Math.floor(random() * open.length)] ?? 0;
    order.push(chains[writer]?.[cursors[writer] ?? 0] as PatchEntry);
    cursors[writer] = (cursors[writer] ?? 0) + 1;
  }
}

async function foldIn(store: InMemoryConeRecordStore, order: readonly PatchEntry[], plan: { batch: number; flush: number; layout: SelectionDirectoryLayout }): Promise<ConeRoot> {
  let root = ConeRoot.empty();
  for (let start = 0; start < order.length; start += plan.batch) {
    const session = new ConeFoldSession({ store, root, flushRecords: plan.flush, directory: plan.layout });
    for (const patch of order.slice(start, start + plan.batch)) {
      expect(await ConeFold.fold(session, patch)).toBeInstanceOf(ConeFolded);
    }
    root = await session.commit();
  }
  return root;
}

function depthOf(records: readonly DirectoryRecord[]): number {
  return Math.max(0, ...records.filter((record) => record instanceof SelectionDirectoryBucket).map((record) => record.path.length));
}

/** The largest bucket a layout allows: `capacity` entries of the longest writer id, the widest chunk numbers, a full mask, at the deepest path. */
function bucketBound(capacity: number): number {
  const entries = Array.from({ length: capacity }, (_unused, position) => {
    const segment = new OrdinalSegment({ kind: 'node', writerId: `${LONG_WRITER.slice(0, 60)}${String(position).padStart(4, '0')}`, index: TOP_SEGMENT });
    return new SelectionDirectoryEntry({ chunk: new OrdinalChunk({ segment, index: 65_535, geometry: V1 }), liveBlocks: (1n << 64n) - 1n });
  });
  // The bucket constructor checks routes against the path, so the bound is measured at the root path and the deepest path's 64 digits added.
  return codec.encode(new SelectionDirectoryBucket({ index: LIVENESS_INDEX, set: 'node', path: '', entries: sortedEntries(entries) })).byteLength + 66;
}

function sortedEntries(entries: readonly SelectionDirectoryEntry[]): SelectionDirectoryEntry[] {
  return [...entries].sort((left, right) => left.chunk.compare(right.chunk));
}

describe('SPIKE #1344: recursively bounded selection directory', () => {
  for (const capacity of [2, 4, 32]) {
    it(`writes byte-identical records for every fold order, batch and flush split, equal to the reference trie (capacity ${String(capacity)})`, async () => {
      const layout = new SelectionDirectoryLayout({ bucketCapacity: capacity });
      const chains = gappedHistory(1344 + capacity, 4, 40);
      const plans = [
        { seed: 1, batch: 1, flush: 4096 }, { seed: 2, batch: 7, flush: 7 }, { seed: 3, batch: 1_000, flush: 3 },
        { seed: 4, batch: 13, flush: 1 }, { seed: 5, batch: 2, flush: 64 },
      ];
      const planes: Array<Map<string, string>> = [];
      let depth = 0;
      for (const plan of plans) {
        const store = new InMemoryConeRecordStore();
        const root = await foldIn(store, interleaving(chains, plan.seed), { ...plan, layout });
        planes.push(planeBytes(store, root));
        const stored = store.allRecords(root).filter(isDirectoryRecord).filter((record) => record.index.equals(LIVENESS_INDEX) && record.set === 'node');
        const expected = referenceRecursiveDirectory(LIVENESS_INDEX, 'node', entriesFromBlocks(store, root, 'node'), capacity);
        const sorted = (records: readonly DirectoryRecord[]): string[] => records.map((record) => `${record.key().toString()}=${hex(codec.encode(record))}`).sort();
        expect(sorted(stored)).toEqual(sorted(expected));
        depth = Math.max(depth, depthOf(stored));
        for (const record of stored) {
          if (record instanceof SelectionDirectoryBucket) {
            expect(record.entries.length).toBeLessThanOrEqual(capacity);
          }
        }
        const read = await ConeSelectionDirectory.read(async (keys) => await store.readRecords(root, keys), { index: LIVENESS_INDEX, set: 'node' });
        expect(read.entries.map((one) => one.chunk.toString())).toEqual(entriesFromBlocks(store, root, 'node')
          .sort((left, right) => left.chunk.compare(right.chunk)).map((one) => one.chunk.toString()));
      }
      for (const plane of planes.slice(1)) {
        expect([...plane]).toEqual([...(planes[0] ?? new Map())]);
      }
      console.log('SPIKE_FOLD_ORDER', JSON.stringify({ capacity, plans: plans.length, records: planes[0]?.size, depth }));
      if (capacity <= 4) {
        expect(depth).toBeGreaterThanOrEqual(3);
      }
    }, 300_000);
  }

  for (const attack of ['boundary', 'interior', 'ground-prefix'] as const) {
    it(`keeps publishing under a single-writer gapped-counter attack with bounded records at every level: ${attack}`, async () => {
      const capacity = 4;
      const layout = new SelectionDirectoryLayout({ bucketCapacity: capacity });
      const store = new InMemoryConeRecordStore();
      const feed = new MemoryConeFeed(LANE);
      const ingest = new ConeIngest({ store, feed, scope: new LaneConeScope(LANE), directory: layout });
      const chunks = attackChunks(attack, 400);
      const bound = bucketBound(capacity);
      const maxima: number[] = [];
      for (let start = 0; start < chunks.length; start += 50) {
        const ops = chunks.slice(start, start + 50).map((chunk, op) =>
          new NodeAdd(`a${String(start + op)}`, new Dot(LONG_WRITER, counterOfChunk(chunk.segment.index, chunk.index))));
        feed.append(LONG_WRITER, ops);
        expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
        const root = (await store.readBasis(HEAD))?.basis.root ?? ConeRoot.empty();
        const records = store.allRecords(root).filter(isDirectoryRecord);
        for (const record of records) {
          expect(codec.overBound(record)).toBeNull();
          expect(codec.encode(record).byteLength).toBeLessThanOrEqual(bound);
          if (record instanceof SelectionDirectoryBucket) {
            expect(record.entries.length).toBeLessThanOrEqual(capacity);
          }
        }
        maxima.push(Math.max(...records.map((record) => codec.encode(record).byteLength)));
      }
      const root = (await store.readBasis(HEAD))?.basis.root ?? ConeRoot.empty();
      const read = await ConeSelectionDirectory.read(async (keys) => await store.readRecords(root, keys), { index: LIVENESS_INDEX, set: 'node' });
      expect(read.entries).toHaveLength(chunks.length);
      const records = store.allRecords(root).filter(isDirectoryRecord);
      // The same chunks under S3a: its largest record grows with the attack; here the largest record stays under a constant.
      const s3a = referenceDirectory(LIVENESS_INDEX, 'node', chunks.map((chunk) => new SelectionDirectoryEntry({ chunk, liveBlocks: 1n })));
      const s3aMax = Math.max(...s3a.map((record) => codec.encode(record).byteLength));
      console.log('SPIKE_ATTACK', JSON.stringify({ attack, ops: chunks.length, capacity, depth: depthOf(records), records: records.length, maxRecordBytes: maxima, bound, s3aMaxRecordBytes: s3aMax }));
      expect(Math.max(...maxima)).toBeLessThanOrEqual(bound);
      expect(s3aMax).toBeGreaterThan(bound * 4);
    }, 300_000);
  }
});

/** The chunks one adversarial writer opens: S3a boundary chunks (root attack), S3a interior chunks (tail attack), or chunks ground to share a route prefix (depth attack). */
function attackChunks(attack: 'boundary' | 'interior' | 'ground-prefix', count: number): OrdinalChunk[] {
  if (attack !== 'ground-prefix') {
    return writerChunks(LONG_WRITER, count, attack);
  }
  const found: OrdinalChunk[] = [];
  for (let position = 256; found.length < count; position += 1) {
    const counter = counterOfChunk(Math.floor(position / 65_536), position % 65_536);
    const chunk = OrdinalChunk.of(new GraphOrdinal({ kind: 'node', writerId: LONG_WRITER, counter }), V1);
    // A two-digit route prefix: one chunk in 256, every one ground into the same subtree.
    if (referenceRoute(chunk).startsWith('00')) {
      found.push(chunk);
    }
  }
  return found;
}
