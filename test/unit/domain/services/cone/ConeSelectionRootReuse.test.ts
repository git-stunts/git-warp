import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import { LIVENESS_INDEX } from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryBucket from '../../../../../src/domain/retained/SelectionDirectoryBucket.ts';
import { SELECTION_BLOCK_SPAN, SELECTION_CHUNK_SPAN } from '../../../../../src/domain/retained/SelectionGeometry.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeIngest from '../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeIngestAdvanced from '../../../../../src/domain/services/cone/ConeIngestAdvanced.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import LaneConeScope from '../../../../../src/domain/services/cone/LaneConeScope.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { directoryRoots } from '../../../../helpers/selectionDirectoryFixtures.ts';

const LANE = 'events';
const WRITER = 'writer';
const [HASH, ORDERED] = directoryRoots({ index: LIVENESS_INDEX, set: 'node' });

async function roots(store: InMemoryConeRecordStore): Promise<{ hash: SelectionDirectoryBucket; ordered: SelectionDirectoryBucket }> {
  const basis = (await store.readBasis(ConeBasisHead.forLane(LANE)))?.basis.root ?? ConeRoot.empty();
  const records = await store.readRecords(basis, [HASH.key(), ORDERED.key()]);
  const hash = records.get(HASH.key());
  const ordered = records.get(ORDERED.key());
  if (!(hash instanceof SelectionDirectoryBucket) || !(ordered instanceof SelectionDirectoryBucket)) {
    throw new Error('the fixture must have two root buckets');
  }
  return { hash, ordered };
}

describe('selection directory root on a mask-only change (#1347)', () => {
  it('keeps the ordered root shared when a fold only changes an existing mask', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const ingest = new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) });
    feed.append(WRITER, [new NodeAdd('a', new Dot(WRITER, 1))]);
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    const before = await roots(store);

    feed.append(WRITER, [new NodeAdd('b', new Dot(WRITER, 1 + 2 * SELECTION_BLOCK_SPAN))]);
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    const after = await roots(store);

    expect(after.ordered).toBe(before.ordered);
    expect(after.hash.entries.flatMap((entry) => entry.blocks())).toEqual([0, 2]);
    expect(before.hash.entries.flatMap((entry) => entry.blocks())).toEqual([0]);
  });

  it('updates both views when a fold opens a new chunk', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const ingest = new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) });
    for (const counter of [1, SELECTION_CHUNK_SPAN + 1]) {
      feed.append(WRITER, [new NodeAdd(`n-${String(counter)}`, new Dot(WRITER, counter))]);
      expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    }
    const { hash, ordered } = await roots(store);
    expect(hash.entries.map((entry) => entry.chunk.index)).toEqual([0, 1]);
    expect(ordered.entries.map((entry) => entry.chunk.index)).toEqual([0, 1]);
  });
});
