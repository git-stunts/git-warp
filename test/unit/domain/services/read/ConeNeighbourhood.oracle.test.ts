import { describe, expect, it } from 'vitest';
import CompleteCoverage from '../../../../../src/domain/api/CompleteCoverage.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeFrontier from '../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import { applyFast } from '../../../../../src/domain/services/JoinReducer.ts';
import { decodeEdgeKey, encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import ConeNeighbourhoodCursor from '../../../../../src/domain/services/read/ConeNeighbourhoodCursor.ts';
import ConeNeighbourhoodPager, { type NeighbourhoodPageEnd } from '../../../../../src/domain/services/read/ConeNeighbourhoodPager.ts';
import EdgesAroundRule from '../../../../../src/domain/services/read/EdgesAroundRule.ts';
import ReadMeter from '../../../../../src/domain/services/read/ReadMeter.ts';
import { edgeVisible } from '../../../../../src/domain/services/state/StateSerializer.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import coneBasisFixture from '../../../../helpers/coneBasisFixture.ts';
import ConeHistoryGenerator, { interleave, type ConeHistoryShape } from '../../../../helpers/ConeHistoryGenerator.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { createRng } from '../../../../helpers/seededRng.ts';

/**
 * #816: at every root of a random multi-writer history, the pages of the edges around each node,
 * which read only the stored adjacency blocks and the records that they name, give the present
 * edges at that node of a full reduction, each one time.
 */
const SEED = 2_816;
const HISTORIES = 2;
const AMPLE = 1_000_000;
const PAGE_SIZES = [1, 3, 100];

const SHAPES: ReadonlyArray<{ readonly name: string; readonly shape: ConeHistoryShape }> = [
  { name: 'dense', shape: { writers: 3, patches: 60, nodes: 4, maxOps: 4, syncChance: 0.5 } },
  { name: 'wide concurrent', shape: { writers: 5, patches: 60, nodes: 6, maxOps: 4, syncChance: 0.2 } },
  { name: 'across a chunk bound', shape: { writers: 3, patches: 60, nodes: 4, maxOps: 4, syncChance: 0.5, counterBase: 65_536 - 6 } },
  { name: 'shared adds', shape: { writers: 3, patches: 60, nodes: 4, maxOps: 4, syncChance: 0.5, sharedAdds: true } },
];

type At = { readonly store: InMemoryConeRecordStore; readonly root: ConeRoot };

/** Every page of `size` of the edges around `subject`, as edge keys in the order read. */
async function around({ store, root }: At, subject: string, size: number): Promise<string[]> {
  const pager = new ConeNeighbourhoodPager({
    cone: ConeLaneBasis.ofLane({ lane: 'graph', store, feed: new MemoryConeFeed('graph') }),
    basis: coneBasisFixture(root, ConeFrontier.empty()), subject, rule: EdgesAroundRule.INSTANCE,
  });
  const edgeKeys: string[] = [];
  let end: NeighbourhoodPageEnd = ConeNeighbourhoodCursor.START;
  while (end instanceof ConeNeighbourhoodCursor) {
    const page = pager.page(end, size, new ReadMeter(AMPLE, AMPLE));
    let next = await page.next();
    while (next.done !== true) {
      edgeKeys.push(encodeEdgeKey(next.value.from, next.value.to, next.value.label));
      next = await page.next();
    }
    end = next.value;
  }
  expect(end).toBe(CompleteCoverage.INSTANCE);
  return edgeKeys;
}

/** Checks each node at one root against `present`, the present edges of the reduction; returns how many edges it compared. */
async function checkRoot(at: At, nodeIds: readonly string[], present: readonly string[]): Promise<number> {
  let compared = 0;
  for (const nodeId of nodeIds) {
    const expected = present.filter((edgeKey) => [decodeEdgeKey(edgeKey).from, decodeEdgeKey(edgeKey).to].includes(nodeId)).sort();
    for (const size of PAGE_SIZES) {
      expect((await around(at, nodeId, size)).sort(), `${nodeId}, page size ${String(size)}`).toEqual(expected);
    }
    compared += expected.length;
  }
  return compared;
}

describe('neighbourhood oracle (#816): the edges around a node equal the reduction of the patches', () => {
  it.each(SHAPES)('at every node, root and page size: $name', async ({ shape }) => {
    let compared = 0;
    for (let run = 0; run < HISTORIES; run += 1) {
      const { chains, nodeIds, edgeKeys } = new ConeHistoryGenerator(SEED + run, shape).generate();
      const store = new InMemoryConeRecordStore();
      const state = WarpState.empty();
      let root = ConeRoot.empty();
      for (const entry of interleave(createRng((SEED + run) ^ 0x816), chains)) {
        const session = new ConeFoldSession({ store, root });
        expect(await ConeFold.fold(session, entry)).toBeInstanceOf(ConeFolded);
        root = await session.commit();
        applyFast(state, entry.patch, entry.sha);
        compared += await checkRoot({ store, root }, nodeIds, edgeKeys.filter((edgeKey) => edgeVisible(state, edgeKey)));
      }
    }
    expect(compared).toBeGreaterThan(200);
  }, 120_000);
});
