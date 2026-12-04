import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import { encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import { edgeAdd, foldSelection, nodeAdd, selectionEntry } from '../../../../helpers/coneSelectionFolds.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';

/*
 * A fold that replaces a representative refuses a store that lost the
 * records it reads to find the dot's other holders (#816 S2, BP-F-1). A
 * missing dot page or edge record must not read as empty, because then the
 * fold drops a still-live edge from the index without a refusal.
 */

const X = 'w_x';
const Y = 'w_y';
const AB = encodeEdgeKey('a', 'b', 'l');
const AC = encodeEdgeKey('a', 'c', 'l');

/** Edges a->b and a->c that share the dot `shared` of Y (#1022), with one record dropped from the store. */
async function damagedStore(shared: Dot, lostKey: ConeRecordKey): Promise<{ store: InMemoryConeRecordStore; root: ConeRoot }> {
  const store = new InMemoryConeRecordStore();
  const root = await foldSelection(store, [
    selectionEntry(X, [nodeAdd('a', X, 1), nodeAdd('b', X, 2), nodeAdd('c', X, 3)]),
    selectionEntry(X, [edgeAdd('a', 'b', 'l', shared), edgeAdd('a', 'c', 'l', shared)]),
  ]);
  const lost = lostKey.toString();
  const kept = store.allRecords(root).filter((record) => record.key().toString() !== lost);
  expect(kept).toHaveLength(store.allRecords(root).length - 1);
  const damaged = new InMemoryConeRecordStore();
  return { store: damaged, root: await damaged.writeRecords(ConeRoot.empty(), kept) };
}

/** Folds Y's smaller add-dot of a->b, which replaces the shared dot as a->b's representative. */
async function foldReplacement(store: InMemoryConeRecordStore, root: ConeRoot, smaller: Dot): Promise<void> {
  const session = new ConeFoldSession({ store, root });
  await ConeFold.fold(session, selectionEntry(Y, [edgeAdd('a', 'b', 'l', smaller)]));
  await session.commit();
}

describe('fail-closed replacement folds (#816 S2, BP-F-1)', () => {
  it('refuses a replacement whose other holder lost its edge record', async () => {
    const { store, root } = await damagedStore(new Dot(Y, 10), ConeRecordKey.forEdge(AC));
    await expect(foldReplacement(store, root, new Dot(Y, 5))).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT',
      message: 'Selection fold replaces a representative whose other holder has no edge record',
      context: { edgeKey: AB, dot: 'w_y:10', owner: AC },
    });
  });

  it('refuses a replacement whose dot page is lost, when the fold does not change that page', async () => {
    const { store, root } = await damagedStore(new Dot(Y, 300), ConeRecordKey.forDotPage('edge', Y, 1));
    await expect(foldReplacement(store, root, new Dot(Y, 5))).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT',
      message: 'Selection fold replaces a representative that its dot page does not claim for the edge',
      context: { edgeKey: AB, dot: 'w_y:300' },
    });
  });

  it('refuses a replacement whose dot page is lost, when the fold changes that page', async () => {
    const { store, root } = await damagedStore(new Dot(Y, 10), ConeRecordKey.forDotPage('edge', Y, 0));
    await expect(foldReplacement(store, root, new Dot(Y, 5))).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT',
      message: 'Selection fold replaces a representative that its dot page does not claim for the edge',
      context: { edgeKey: AB, dot: 'w_y:10' },
    });
  });
});
