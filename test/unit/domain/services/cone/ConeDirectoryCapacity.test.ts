import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import type OrdinalChunk from '../../../../../src/domain/retained/OrdinalChunk.ts';
import { LIVENESS_INDEX } from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryLeaf from '../../../../../src/domain/retained/SelectionDirectoryLeaf.ts';
import SelectionDirectoryRoot from '../../../../../src/domain/retained/SelectionDirectoryRoot.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeDirectoryCapacityObstruction from '../../../../../src/domain/services/cone/ConeDirectoryCapacityObstruction.ts';
import ConeFrontier from '../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeIngest from '../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeIngestAdvanced from '../../../../../src/domain/services/cone/ConeIngestAdvanced.ts';
import ConeIngestObstructed from '../../../../../src/domain/services/cone/ConeIngestObstructed.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRecordOverBound from '../../../../../src/domain/services/cone/ConeRecordOverBound.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionDirectory from '../../../../../src/domain/services/cone/ConeSelectionDirectory.ts';
import LaneConeScope from '../../../../../src/domain/services/cone/LaneConeScope.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import ConeRecordCborCodec from '../../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec, requireBoundedCbor } from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { chunkOf, counterOfChunk, endsLeaf, entryOfChunk, writerChunks } from '../../../../helpers/selectionLeafChunks.ts';

const LANE = 'events';
const HEAD = ConeBasisHead.forLane(LANE);
/** The longest writer id a ref accepts (`MAX_WRITER_ID_LENGTH`), so each root end has the most bytes. */
const LONG_WRITER = `w${'x'.repeat(63)}`;
/** The shortest writer id, so each leaf entry has the fewest bytes and the item count binds first. */
const SHORT_WRITER = 'a';
/** The decode bound of every cone record: `MAX_CBOR_DECODE_BYTES` and the item ceiling of `CborCodec`. */
const DECODE_BYTES = 5 * 1024 * 1024;
const DECODE_ITEMS = 1_000_000;
/** Above 65,535 ends or entries, a CBOR array header has a fixed width, so each added end adds the same bytes and items. */
const WIDE_ARRAY = 65_536;
const codec = new ConeRecordCborCodec(new CborCodec());

const rootOf = (ends: readonly OrdinalChunk[]): SelectionDirectoryRoot => new SelectionDirectoryRoot({ index: LIVENESS_INDEX, set: 'node', ends });
const tailOf = (entries: SelectionDirectoryLeaf['entries'], rooted: boolean): SelectionDirectoryLeaf =>
  new SelectionDirectoryLeaf({ index: LIVENESS_INDEX, set: 'node', end: null, rooted, entries });

/** The boundary chunks of the long writer, enough for a root past the byte bound and the chunk after them. */
const LONG_ENDS = writerChunks(LONG_WRITER, 74_000, 'boundary');

/**
 * The most ends a root of the long writer can list and still decode,
 * computed from the encoded size, which is linear in the ends above
 * 65,535 because every end encodes to the same bytes.
 */
function rootCapacity(): number {
  const first = codec.encode(rootOf(LONG_ENDS.slice(0, WIDE_ARRAY))).byteLength;
  const perEnd = codec.encode(rootOf(LONG_ENDS.slice(0, WIDE_ARRAY + 1))).byteLength - first;
  return WIDE_ARRAY + Math.floor((DECODE_BYTES - first) / perEnd);
}
const ROOT_CAPACITY = rootCapacity();

/** The first interior chunk of the long writer after `after`, in the same segment. */
function interiorAfter(after: OrdinalChunk): OrdinalChunk {
  for (let index = after.index + 1; ; index += 1) {
    const chunk = chunkOf(LONG_WRITER, counterOfChunk(after.segment.index, index));
    if (!endsLeaf(chunk)) {
      return chunk;
    }
  }
}

/** The end at `position` of the long writer's boundary chunks. */
function longEnd(position: number): OrdinalChunk {
  const end = LONG_ENDS[position];
  if (end === undefined) {
    throw new RangeError(`the fixture has no boundary chunk at ${String(position)}`);
  }
  return end;
}

/** A node add of the long writer whose gapped dot counter opens `chunk`. */
function opensChunk(chunk: OrdinalChunk, node: string): NodeAdd {
  const counter = counterOfChunk(chunk.segment.index, chunk.index);
  return new NodeAdd(node, new Dot(chunk.segment.writerId, counter));
}

/** A lane whose published basis holds a liveness directory with the root `ends` and an empty tail, and no folded writer. */
async function laneAt(ends: readonly OrdinalChunk[]): Promise<{ store: InMemoryConeRecordStore; feed: MemoryConeFeed; ingest: ConeIngest }> {
  const store = new InMemoryConeRecordStore();
  // A fold reads only the root, the tail and the leaves its changes land in; these changes land in the tail.
  const root = await store.writeRecords(ConeRoot.empty(), [rootOf(ends), tailOf([], true)]);
  await store.publishBasis(HEAD, new ConeBasis(root, ConeFrontier.empty()), null);
  const feed = new MemoryConeFeed(LANE);
  return { store, feed, ingest: new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) }) };
}

describe('selection directory capacity (#1292 F-1, ruling A)', () => {
  it('admits a root at the decode bound and refuses one more end', () => {
    // The documented capacity: 73,842 ends of 64-character writer ids, about 1.18 million entries at 16 per leaf.
    expect(ROOT_CAPACITY).toBe(73_842);
    expect(LONG_ENDS.length).toBeGreaterThan(ROOT_CAPACITY);
    expect(codec.overBound(rootOf(LONG_ENDS.slice(0, ROOT_CAPACITY)))).toBeNull();
    const over = codec.overBound(rootOf(LONG_ENDS.slice(0, ROOT_CAPACITY + 1)));
    expect(over?.key.equals(ConeRecordKey.forSelectionDirectoryRoot({ index: LIVENESS_INDEX, set: 'node' }))).toBe(true);
    expect(over?.reason).toContain('encoded byte length');
    expect(over?.encodedBytes).toBeGreaterThan(DECODE_BYTES);
  });

  it('publishes the root that reaches the bound exactly', async () => {
    const { store, feed, ingest } = await laneAt(LONG_ENDS.slice(0, ROOT_CAPACITY - 1));
    const newcomer = longEnd(ROOT_CAPACITY - 1);
    expect(endsLeaf(newcomer)).toBe(true);
    feed.append(LONG_WRITER, [opensChunk(newcomer, 'n')]);
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    const stored = await store.readBasis(HEAD);
    const root = (await store.readRecords(stored?.basis.root ?? ConeRoot.empty(), [rootOf(LONG_ENDS.slice(0, 1)).key()])).records()[0];
    expect(root instanceof SelectionDirectoryRoot ? root.ends.length : 0).toBe(ROOT_CAPACITY);
    expect(root instanceof SelectionDirectoryRoot ? codec.overBound(root) : 'absent').toBeNull();
  });

  it('refuses the fold that adds one more end, publishes nothing and keeps the history (atomic)', async () => {
    const { store, feed, ingest } = await laneAt(LONG_ENDS.slice(0, ROOT_CAPACITY));
    const before = await store.readBasis(HEAD);
    const writesBefore = store.recordWrites;
    const newcomer = longEnd(ROOT_CAPACITY);
    // The first patch folds on its own; the second would add an end past the bound. The run publishes neither.
    feed.append(LONG_WRITER, [opensChunk(interiorAfter(longEnd(ROOT_CAPACITY - 1)), 'm')]);
    feed.append(LONG_WRITER, [opensChunk(newcomer, 'n')]);
    const outcome = await ingest.advance();
    const obstruction = outcome instanceof ConeIngestObstructed ? outcome.obstruction : null;
    expect(obstruction).toBeInstanceOf(ConeDirectoryCapacityObstruction);
    expect(obstruction?.code).toBe('E_CONE_DIRECTORY_CAPACITY');
    expect(obstruction instanceof ConeDirectoryCapacityObstruction ? obstruction.patchSha : null).toBe(feed.chains.get(LONG_WRITER)?.[1]?.sha);
    expect(await store.readBasis(HEAD)).toBe(before);
    expect(store.recordWrites).toBe(writesBefore);
    expect(store.retained(LANE)).toEqual([]);
    expect(feed.chains.get(LONG_WRITER)?.length).toBe(2);
    // Deterministic: the next attempt meets the same patch and the same bound.
    const again = await ingest.advance();
    const repeated = again instanceof ConeIngestObstructed ? again.obstruction : null;
    expect(repeated?.describe()).toBe(obstruction?.describe());
  });

  it('refuses a bound value or an obstruction without its evidence', () => {
    const key = rootOf(LONG_ENDS.slice(0, 1)).key();
    const bound = new ConeRecordOverBound({ key, encodedBytes: 1, reason: 'encoded byte length 1 exceeds 0' });
    expect(() => new ConeRecordOverBound({ key, encodedBytes: -1, reason: 'x' })).toThrow(ConeRecordError);
    expect(() => new ConeRecordOverBound({ key, encodedBytes: 1, reason: '' })).toThrow(ConeRecordError);
    expect(() => new ConeDirectoryCapacityObstruction({ patchSha: '', overBound: bound })).toThrow(ConeRecordError);
    expect(new ConeDirectoryCapacityObstruction({ patchSha: 'abc', overBound: bound }).describe()).toContain('Patch abc would grow');
  });

  it('lets one writer open one directory entry per op with gapped dot counters', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const chunks = writerChunks(LONG_WRITER, 48, 'interior');
    feed.append(LONG_WRITER, chunks.map((chunk, op) => opensChunk(chunk, `g${String(op)}`)));
    expect(await new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) }).advance()).toBeInstanceOf(ConeIngestAdvanced);
    const root = (await store.readBasis(HEAD))?.basis.root ?? ConeRoot.empty();
    const directory = await ConeSelectionDirectory.read(async (keys) => await store.readRecords(root, keys), { index: LIVENESS_INDEX, set: 'node' });
    // Interior chunks only: the adversary keeps every entry in the tail, which no boundary cuts.
    expect(directory.entries.map((entry) => entry.chunk.toString())).toEqual(chunks.map((chunk) => chunk.toString()));
    expect(directory.keys).toHaveLength(2);
  });

  it('refuses a tail at the decode item bound that gapped interior chunks fill', () => {
    const chunks = writerChunks(SHORT_WRITER, 170_000, 'interior');
    const entries = chunks.map((chunk) => entryOfChunk(chunk));
    const itemsOf = (count: number): number => itemCount(codec.encode(tailOf(entries.slice(0, count), false)));
    const first = itemsOf(WIDE_ARRAY);
    const perEntry = itemsOf(WIDE_ARRAY + 1) - first;
    const capacity = WIDE_ARRAY + Math.floor((DECODE_ITEMS - first) / perEntry);
    expect(capacity).toBe(166_664);
    expect(codec.overBound(tailOf(entries.slice(0, capacity), false))).toBeNull();
    const over = codec.overBound(tailOf(entries.slice(0, capacity + 1), false));
    expect(over?.reason).toContain('item count');
    expect(over?.encodedBytes).toBeLessThan(DECODE_BYTES);
  });
});

/** The data items of `bytes` as the decoder counts them: the smallest item ceiling under which the decode bound admits them. */
function itemCount(bytes: Uint8Array): number {
  const admits = (maxItems: number): boolean => {
    try {
      requireBoundedCbor(bytes, undefined, { maxBytes: DECODE_BYTES, structureLimits: { maxContainerEntries: DECODE_ITEMS, maxDepth: 32, maxItems } });
      return true;
    } catch {
      return false;
    }
  };
  let low = 1;
  let high = DECODE_ITEMS * 2;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (admits(middle)) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}
