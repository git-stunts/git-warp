import { describe, expect, it } from 'vitest';
import type PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import CompleteCoverage from '../../../../../src/domain/api/CompleteCoverage.ts';
import NodeSelection from '../../../../../src/domain/api/NodeSelection.ts';
import NodeRecord from '../../../../../src/domain/graph/NodeRecord.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeFrontier from '../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ContentAttachmentProjection from '../../../../../src/domain/services/ContentAttachmentProjection.ts';
import { applyFast } from '../../../../../src/domain/services/JoinReducer.ts';
import ConeSelectionPager from '../../../../../src/domain/services/read/ConeSelectionPager.ts';
import NodeSelectionPlan from '../../../../../src/domain/services/read/NodeSelectionPlan.ts';
import SelectionCursor from '../../../../../src/domain/services/read/SelectionCursor.ts';
import ReadMeter from '../../../../../src/domain/services/read/ReadMeter.ts';
import type { PageEnd } from '../../../../../src/domain/services/read/ReadPager.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import coneBasisFixture from '../../../../helpers/coneBasisFixture.ts';
import ConeHistoryGenerator, { interleave, type ConeHistoryShape } from '../../../../helpers/ConeHistoryGenerator.ts';
import elementsWithSharedAdds from '../../../../helpers/elementsWithSharedAdds.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { createRng } from '../../../../helpers/seededRng.ts';

/**
 * #816 S4: at every root of a generated history, each node selection gives the nodes of a full
 * reduction that meet it, at each page size, and in the same order for each fold order. The
 * store refuses the record of every other node, except one that shares an add with another node.
 */
const SEED = 816;
const HISTORIES = 5;
const AMPLE = 1_000_000;
const PAGE_SIZES = [1, 2, 100];

const SHAPES: ReadonlyArray<{ readonly name: string; readonly shape: ConeHistoryShape }> = [
  { name: 'small dense', shape: { writers: 3, patches: 30, nodes: 4, maxOps: 3, syncChance: 0.5, presence: true } },
  { name: 'wide concurrent', shape: { writers: 5, patches: 40, nodes: 8, maxOps: 4, syncChance: 0.2, presence: true } },
  { name: 'across a block bound', shape: { writers: 3, patches: 30, nodes: 4, maxOps: 4, syncChance: 0.5, presence: true, counterBase: 1_024 - 6 } },
  { name: 'across a chunk bound', shape: { writers: 3, patches: 30, nodes: 4, maxOps: 4, syncChance: 0.5, presence: true, counterBase: 65_536 - 6 } },
  { name: 'shared adds', shape: { writers: 3, patches: 30, nodes: 4, maxOps: 4, syncChance: 0.5, presence: true, sharedAdds: true } },
];

/** Every non-empty conjunction of the generated keys and content, and one key that no node has. */
const SELECTIONS: readonly NodeSelection[] = [
  ...Array.from({ length: 31 }, (_unused, mask) => mask + 1).map((mask) => NodeSelection.of({
    properties: ['title', 'score', 'kind', '_content'].filter((_key, bit) => (mask & (1 << bit)) !== 0), content: (mask & 16) !== 0,
  })),
  NodeSelection.of({ properties: ['title', 'never-written'] }),
];

/** The nodes of a full reduction that meet each selection, sorted: the reference. */
function reduced(state: WarpState): (selection: NodeSelection) => string[] {
  const shown = new Map<string, Set<string>>();
  const show = (name: string, owner: object): void => {
    if (owner instanceof NodeRecord) {
      shown.set(name, (shown.get(name) ?? new Set()).add(owner.id.toString()));
    }
  };
  state.attachmentRecords().forEach((record) => show(`property ${record.key.toString()}`, record.owner));
  ContentAttachmentProjection.fromState(state).forEach((record) => show('content', record.owner));
  return ({ properties, content }) => {
    const wanted = [...properties.map((key) => `property ${key}`), ...(content ? ['content'] : [])].map((name) => shown.get(name) ?? new Set<string>());
    return [...wanted[0] ?? []].filter((nodeId) => wanted.every((ids) => ids.has(nodeId))).sort();
  };
}

/** A store that reads the node records of `allowed` only. */
function only(store: InMemoryConeRecordStore, allowed: readonly string[], sharing: readonly string[]): InMemoryConeRecordStore {
  const view = store.fork();
  const permitted = new Set([...sharing, ...allowed.map((nodeId) => ConeRecordKey.forNode(nodeId).toString())]);
  const read = view.readRecords.bind(view);
  view.readRecords = async (root, keys) => {
    expect(keys.filter((key) => key.family === 'node' && !permitted.has(key.toString())).map(String), 'nonmatching nodes read').toEqual([]);
    return await read(root, keys);
  };
  return view;
}

async function selected(store: InMemoryConeRecordStore, root: ConeRoot, selection: NodeSelection, size: number): Promise<string[]> {
  const cone = ConeLaneBasis.ofLane({ lane: 'graph', store, feed: new MemoryConeFeed('graph') });
  const pager = new ConeSelectionPager({ cone, basis: coneBasisFixture(root, ConeFrontier.empty()), plan: new NodeSelectionPlan(selection) });
  const ids: string[] = [];
  let end: PageEnd<SelectionCursor> = SelectionCursor.START;
  while (end instanceof SelectionCursor) {
    const page = pager.page(end, size, new ReadMeter(AMPLE, AMPLE));
    let next = await page.next();
    let emitted = 0;
    while (next.done !== true) {
      ids.push(next.value.subject);
      emitted += 1;
      next = await page.next();
    }
    end = next.value;
    // A page that continues is full.
    expect(emitted === size || end === CompleteCoverage.INSTANCE).toBe(true);
  }
  expect(end).toBe(CompleteCoverage.INSTANCE);
  return ids;
}

type Tally = { nodes: number; paged: number; shared: number };

/** Checks every selection against the reduction, and returns the order each one gave. */
async function checkRoot(store: InMemoryConeRecordStore, root: ConeRoot, state: WarpState, tally: Tally): Promise<string[][]> {
  const expected = reduced(state);
  const sharing = elementsWithSharedAdds(store.allRecords(root));
  tally.shared += sharing.length;
  const orders: string[][] = [];
  for (const selection of SELECTIONS) {
    const matching = expected(selection);
    const view = only(store, matching, sharing);
    const [first = [], ...rest] = await Promise.all(PAGE_SIZES.map(async (size) => await selected(view, root, selection, size)));
    const name = `${selection.properties.join('+')}${selection.content ? '+content' : ''}`;
    expect([...first].sort(), name).toEqual(matching);
    rest.forEach((order) => expect(order, name).toEqual(first));
    tally.nodes += first.length;
    tally.paged += first.length > 1 ? 1 : 0;
    orders.push(first);
  }
  return orders;
}

async function foldChecked(order: readonly PatchEntry[], checkEach: boolean, tally: Tally): Promise<string[][]> {
  const store = new InMemoryConeRecordStore();
  const state = WarpState.empty();
  let root = ConeRoot.empty();
  for (const [position, entry] of order.entries()) {
    const session = new ConeFoldSession({ store, root });
    expect(await ConeFold.fold(session, entry)).toBeInstanceOf(ConeFolded);
    root = await session.commit();
    applyFast(state, entry.patch, entry.sha);
    if (checkEach && position % 5 === 0) {
      await checkRoot(store, root, state, tally);
    }
  }
  return await checkRoot(store, root, state, tally);
}

describe('node selection oracle (#816 S4): a paged selection equals the filter of a full reduction', () => {
  it.each(SHAPES)('for every conjunction, page size and fold order: $name', async ({ shape }) => {
    const tally: Tally = { nodes: 0, paged: 0, shared: 0 };
    for (let run = 0; run < HISTORIES; run += 1) {
      const history = new ConeHistoryGenerator(SEED + run, shape).generate();
      const rng = createRng((SEED + run) ^ 0x816);
      const first = await foldChecked(interleave(rng, history.chains), true, tally);
      expect(await foldChecked(interleave(rng, history.chains), false, tally), `order across fold orders, seed ${String(SEED + run)}`).toEqual(first);
    }
    expect(tally.nodes).toBeGreaterThan(100);
    expect(tally.paged).toBeGreaterThan(20);
    expect(tally.shared > 50).toBe(shape.sharedAdds === true);
  }, 120_000);
});
