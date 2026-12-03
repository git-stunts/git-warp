import { describe, expect, it } from 'vitest';
import type PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryPage from '../../../../../src/domain/retained/SelectionDirectoryPage.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionReader from '../../../../../src/domain/services/cone/ConeSelectionReader.ts';
import { reducePatches } from '../../../../../src/domain/services/JoinReducer.ts';
import { decodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import ConeHistoryGenerator, { interleave, type ConeHistoryShape } from '../../../../helpers/ConeHistoryGenerator.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import { createRng } from '../../../../helpers/seededRng.ts';

/*
 * The adjacency and label indexes hold each edge's representatives: the
 * first add-dot of each writer that added it (#816 S2, #1288). Random
 * multi-writer histories with concurrent adds and removes check the two
 * properties that rule rests on: every fold order writes the same plane, and
 * a read at any root selects exactly the edges a full reduction of the same
 * patches keeps alive.
 */

const SHAPES: readonly ConeHistoryShape[] = [
  { writers: 3, patches: 30, nodes: 4, maxOps: 3, syncChance: 0.5 },
  { writers: 5, patches: 60, nodes: 8, maxOps: 4, syncChance: 0.2 },
  { writers: 3, patches: 120, nodes: 6, maxOps: 3, syncChance: 0.8 },
];
const ORDER_SEEDS = 10;
const ORDERS = 4;
const HISTORY_SEEDS = 3;

type Plane = Map<string, OrdinalBitmapBlock | SelectionDirectoryPage>;

/** Folds each patch in its own session and calls `onRoot` with each root and the prefix length. */
async function foldEach(
  store: InMemoryConeRecordStore, order: readonly PatchEntry[], onRoot: (root: ConeRoot, prefix: number) => Promise<void> = async () => {},
): Promise<ConeRoot> {
  let root = ConeRoot.empty();
  for (const [position, patch] of order.entries()) {
    const session = new ConeFoldSession({ store, root });
    expect(await ConeFold.fold(session, patch)).toBeInstanceOf(ConeFolded);
    root = await session.commit();
    await onRoot(root, position + 1);
  }
  return root;
}

function planeOf(store: InMemoryConeRecordStore, root: ConeRoot): Plane {
  return new Map(store.allRecords(root).flatMap((record) =>
    (record instanceof OrdinalBitmapBlock || record instanceof SelectionDirectoryPage ? [[record.key().toString(), record] as const] : [])));
}

function samePlane(left: Plane, right: Plane): boolean {
  return left.size === right.size && [...left].every(([key, record]) => {
    const other = right.get(key);
    return record instanceof OrdinalBitmapBlock
      ? other instanceof OrdinalBitmapBlock && other.equals(record)
      : other instanceof SelectionDirectoryPage && other.equals(record);
  });
}

function holds(index: SelectionIndex, edgeKey: string): boolean {
  const { from, to, label } = decodeEdgeKey(edgeKey);
  if (index.family === 'out') {
    return from === index.subject;
  }
  return index.family === 'in' ? to === index.subject : label === index.subject;
}

describe('per-writer edge representatives in the adjacency and label indexes (#816 S2, #1288)', () => {
  it('writes the same selection plane in every fold order of random concurrent histories', async () => {
    let compared = 0;
    for (const [shapeIndex, shape] of SHAPES.entries()) {
      for (let seed = 1; seed <= ORDER_SEEDS; seed += 1) {
        const history = new ConeHistoryGenerator(seed * 7919 + shapeIndex, shape).generate();
        const rng = createRng(seed ^ 0x1288);
        const planes: Plane[] = [];
        for (let run = 0; run < ORDERS; run += 1) {
          const store = new InMemoryConeRecordStore();
          planes.push(planeOf(store, await foldEach(store, interleave(rng, history.chains))));
        }
        for (const plane of planes.slice(1)) {
          expect(samePlane(plane, planes[0] ?? new Map()), `history seed ${String(history.seed)}`).toBe(true);
          compared += 1;
        }
      }
    }
    expect(compared).toBe(SHAPES.length * ORDER_SEEDS * (ORDERS - 1));
  }, 300_000);

  it('selects exactly the live edges of every index at every root of a fold', async () => {
    let reads = 0;
    for (const [shapeIndex, shape] of SHAPES.entries()) {
      for (let seed = 1; seed <= HISTORY_SEEDS; seed += 1) {
        const history = new ConeHistoryGenerator(seed * 104_729 + shapeIndex, shape).generate();
        const order = interleave(createRng(seed ^ 0x5eed), history.chains);
        const labels = [...new Set(history.edgeKeys.map((edgeKey) => decodeEdgeKey(edgeKey).label))];
        const indexes = [
          ...history.nodeIds.flatMap((nodeId) => [SelectionIndex.adjacency('out', nodeId), SelectionIndex.adjacency('in', nodeId)]),
          ...labels.map((label) => SelectionIndex.label(label)),
        ];
        const store = new InMemoryConeRecordStore();
        const reader = new ConeSelectionReader(store);
        await foldEach(store, order, async (root, prefix) => {
          const full = reducePatches(order.slice(0, prefix).map((patch) => ({ patch: patch.patch, sha: patch.sha })));
          const alive = [...full.edgeAlive.entries.keys()].filter((edgeKey) => full.edgeAlive.contains(edgeKey));
          for (const index of indexes) {
            const selected = await reader.liveEdges(root, index);
            expect([...selected.edgeKeys].sort(), `${index.toString()} after ${String(prefix)} patches, history seed ${String(history.seed)}`)
              .toEqual(alive.filter((edgeKey) => holds(index, edgeKey)).sort());
            reads += 1;
          }
        });
      }
    }
    expect(reads).toBeGreaterThan(0);
  }, 300_000);
});
