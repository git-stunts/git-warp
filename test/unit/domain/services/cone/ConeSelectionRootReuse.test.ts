import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import { LIVENESS_INDEX } from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import { SELECTION_BLOCK_SPAN } from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionDirectoryLeaf from '../../../../../src/domain/retained/SelectionDirectoryLeaf.ts';
import SelectionDirectoryRoot from '../../../../../src/domain/retained/SelectionDirectoryRoot.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeIngest from '../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeIngestAdvanced from '../../../../../src/domain/services/cone/ConeIngestAdvanced.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import LaneConeScope from '../../../../../src/domain/services/cone/LaneConeScope.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { leafChunks } from '../../../../helpers/selectionLeafChunks.ts';

const LANE = 'events';
/** The first chunk of a generated writer that ends a leaf: one entry of it gives the liveness directory a root. */
const BOUNDARY = leafChunks(1, 'boundary')[0];
const ROOT_KEY = ConeRecordKey.forSelectionDirectoryRoot({ index: LIVENESS_INDEX, set: 'node' });

afterEach(() => {
  vi.restoreAllMocks();
});

/** The liveness root and the leaf of the boundary chunk under the lane's published basis. */
async function directory(store: InMemoryConeRecordStore): Promise<{ root: unknown; leaf: unknown }> {
  const basis = (await store.readBasis(ConeBasisHead.forLane(LANE)))?.basis.root ?? ConeRoot.empty();
  const leafKey = ConeRecordKey.forSelectionDirectoryLeaf({ index: LIVENESS_INDEX, set: 'node', end: BOUNDARY ?? null });
  const records = await store.readRecords(basis, [ROOT_KEY, leafKey]);
  return { root: records.get(ROOT_KEY), leaf: records.get(leafKey) };
}

describe('selection directory root on a mask-only change (#1292, CodeRabbit 4807013564)', () => {
  it('keeps the stored root, and neither rebuilds nor compares it, when a fold adds no leaf end', async () => {
    expect(BOUNDARY).toBeDefined();
    const writer = BOUNDARY?.segment.writerId ?? '';
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const ingest = new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) });
    // The first node opens the boundary chunk: an entry, its leaf and a root that lists it.
    feed.append(writer, [new NodeAdd('a', new Dot(writer, 1))]);
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    const before = await directory(store);
    expect(before.root).toBeInstanceOf(SelectionDirectoryRoot);

    // The second node lands in another block of the same chunk: only the entry's mask changes.
    const withEnds = vi.spyOn(SelectionDirectoryRoot.prototype, 'withEnds');
    const equals = vi.spyOn(SelectionDirectoryRoot.prototype, 'equals');
    feed.append(writer, [new NodeAdd('b', new Dot(writer, 1 + 2 * SELECTION_BLOCK_SPAN))]);
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    const after = await directory(store);

    expect(withEnds).not.toHaveBeenCalled();
    expect(equals).not.toHaveBeenCalled();
    expect(after.root).toBe(before.root);
    // The leaf did change: its entry marks a second live block.
    expect(after.leaf instanceof SelectionDirectoryLeaf && before.leaf instanceof SelectionDirectoryLeaf && after.leaf.equals(before.leaf)).toBe(false);
  });

  it('still adds the end to the root when a fold opens a new boundary chunk', async () => {
    const [first, second] = leafChunks(2, 'boundary');
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const ingest = new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) });
    for (const chunk of [first, second]) {
      const writer = chunk?.segment.writerId ?? '';
      feed.append(writer, [new NodeAdd(`n-${writer}`, new Dot(writer, 1))]);
      expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    }
    const { root } = await directory(store);
    expect(root instanceof SelectionDirectoryRoot ? root.ends.map((end) => end.toString()) : null).toEqual([first, second].map((chunk) => chunk?.toString()));
  });
});
