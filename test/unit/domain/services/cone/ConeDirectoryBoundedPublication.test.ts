import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryAddress from '../../../../../src/domain/retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryLayout from '../../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeIngest from '../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeIngestAdvanced from '../../../../../src/domain/services/cone/ConeIngestAdvanced.ts';
import ConeIngestObstructed from '../../../../../src/domain/services/cone/ConeIngestObstructed.ts';
import type { ConeRecord } from '../../../../../src/domain/services/cone/ConeRecord.ts';
import ConeRecordOverBound from '../../../../../src/domain/services/cone/ConeRecordOverBound.ts';
import ConeRecordSnapshot from '../../../../../src/domain/services/cone/ConeRecordSnapshot.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionDirectory from '../../../../../src/domain/services/cone/ConeSelectionDirectory.ts';
import ConeSelectionTree, { readNode } from '../../../../../src/domain/services/cone/ConeSelectionTree.ts';
import LaneConeScope from '../../../../../src/domain/services/cone/LaneConeScope.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import ConeRecordCborCodec from '../../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { chunkOf, entryOfChunk } from '../../../../helpers/selectionDirectoryFixtures.ts';

const LANE = 'events';
const WRITER = 'w'.repeat(64);
const CHUNKS = 48;
const DIRECTORY_BYTE_LIMIT = 384;
const directoryLayout = new SelectionDirectoryLayout(2);
const codec = new ConeRecordCborCodec(new CborCodec());

function isDirectoryRecord(record: ConeRecord): boolean {
  return record.key().family === 'selection' && !(record instanceof OrdinalBitmapBlock);
}

/** Use the real encoded bytes to exercise the directory guard at a small fixture boundary. */
class DirectoryByteBudgetStore extends InMemoryConeRecordStore {
  override recordOverBound(record: ConeRecord): ConeRecordOverBound | null {
    if (isDirectoryRecord(record)) {
      const encodedBytes = codec.encode(record).byteLength;
      if (encodedBytes > DIRECTORY_BYTE_LIMIT) {
        return new ConeRecordOverBound({
          key: record.key(),
          encodedBytes,
          reason: `encoded directory record exceeds ${String(DIRECTORY_BYTE_LIMIT)} fixture bytes`,
        });
      }
    }
    return super.recordOverBound(record);
  }
}

describe('bounded selection directory publication (#1347)', () => {
  it('inserts chunks inside and outside the relocated branch in one update', async () => {
    const ordered = SelectionDirectoryAddress.root(
      { index: LIVENESS_INDEX, set: 'node' }, new SelectionDirectoryLayout(1), 'ordinal',
    );
    const existing = entryOfChunk(chunkOf('alice'), 0n);
    const sibling = entryOfChunk(chunkOf('allen'), 0n);
    const inside = entryOfChunk(chunkOf('ally'), 0n);
    const outside = entryOfChunk(chunkOf('zane'), 0n);
    let snapshot = ConeRecordSnapshot.empty();
    const tree = new ConeSelectionTree(async () => await Promise.resolve(snapshot));
    const initial = [existing, sibling].map((entry) => ({ chunk: entry.chunk, apply: () => entry }));
    snapshot = snapshot.with(await tree.update(ordered, null, initial));

    const prior = readNode(snapshot, ordered);
    expect(prior?.chunkCount).toBe(2);
    const updates = [inside, outside].map((entry) => ({ chunk: entry.chunk, apply: () => entry }));
    snapshot = snapshot.with(await tree.update(ordered, prior, updates));

    const expected = [existing, sibling, inside, outside].map((entry) => ({ chunk: entry.chunk, apply: () => entry }));
    const rebuilt = await tree.update(ordered, null, expected);
    expect(readNode(snapshot, ordered)?.chunkCount).toBe(4);
    for (const record of rebuilt) {
      expect(snapshot.get(record.key())).toEqual(record);
    }
  });

  it('publishes the next patch and retains every chunk under a per-record byte limit', async () => {
    const store = new DirectoryByteBudgetStore();
    const feed = new MemoryConeFeed(LANE);
    const ingest = new ConeIngest({ store, feed, scope: new LaneConeScope(LANE), directory: directoryLayout });
    const { chunkSpan } = SelectionGeometry.chunks();
    // Each legacy directory tuple includes the full 64-byte writer. At this
    // limit its root can name at most six ends and each of its seven leaves
    // can hold at most six entries. Exercise the bound without choosing cuts.
    const adds = Array.from({ length: CHUNKS }, (_value, index) =>
      new NodeAdd(`node-${String(index)}`, new Dot(WRITER, index * chunkSpan + 1)));

    feed.append(WRITER, adds.slice(0, 1));
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    const nextPatch = feed.append(WRITER, adds.slice(1));

    const next = await ingest.advance();
    expect(next, next instanceof ConeIngestObstructed ? next.obstruction.describe() : undefined)
      .toBeInstanceOf(ConeIngestAdvanced);
    const stored = await store.readBasis(ConeBasisHead.forLane(LANE));
    expect(stored?.basis.frontier.position(WRITER)?.sha).toBe(nextPatch.sha);

    const root = stored?.basis.root ?? ConeRoot.empty();
    const directory = await ConeSelectionDirectory.read(
      async (keys) => await store.readRecords(root, keys),
      { index: LIVENESS_INDEX, set: 'node' }, directoryLayout,
    );
    expect(directory.entries.map((entry) => entry.chunk.index)).toEqual(adds.map((_add, index) => index));
    expect(directory.entries.every((entry) => entry.liveBlocks === 1n)).toBe(true);

    const directoryRecords = store.allRecords(root).filter(isDirectoryRecord);
    expect(directoryRecords.length).toBeGreaterThan(1);
    for (const record of directoryRecords) {
      expect(codec.encode(record).byteLength).toBeLessThanOrEqual(DIRECTORY_BYTE_LIMIT);
    }
  });
});
