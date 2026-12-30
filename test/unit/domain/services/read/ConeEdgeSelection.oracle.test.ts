import { describe, expect, it } from 'vitest';
import type PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import CompleteCoverage from '../../../../../src/domain/api/CompleteCoverage.ts';
import EdgeQuestion from '../../../../../src/domain/api/EdgeQuestion.ts';
import EdgeSelection, { type EdgeSelectionCriteria } from '../../../../../src/domain/api/EdgeSelection.ts';
import type OpticEdgeReading from '../../../../../src/domain/api/OpticEdgeReading.ts';
import type { AttachmentOwnerRecord } from '../../../../../src/domain/graph/AttachmentRecord.ts';
import EdgeRecord from '../../../../../src/domain/graph/EdgeRecord.ts';
import type ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeEdgeRecord from '../../../../../src/domain/services/cone/ConeEdgeRecord.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeFrontier from '../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ContentAttachmentProjection from '../../../../../src/domain/services/ContentAttachmentProjection.ts';
import { applyFast } from '../../../../../src/domain/services/JoinReducer.ts';
import { decodeEdgeKey, encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import ConeExactReader from '../../../../../src/domain/services/read/ConeExactReader.ts';
import ConeSelectionPager from '../../../../../src/domain/services/read/ConeSelectionPager.ts';
import EdgeSelectionPlan from '../../../../../src/domain/services/read/EdgeSelectionPlan.ts';
import ReadMeter from '../../../../../src/domain/services/read/ReadMeter.ts';
import type { PageEnd } from '../../../../../src/domain/services/read/ReadPager.ts';
import SelectionCursor from '../../../../../src/domain/services/read/SelectionCursor.ts';
import { edgeVisible } from '../../../../../src/domain/services/state/StateSerializer.ts';
import WarpState from '../../../../../src/domain/services/state/WarpState.ts';
import coneBasisFixture from '../../../../helpers/coneBasisFixture.ts';
import ConeHistoryGenerator, { interleave, type ConeHistoryShape } from '../../../../helpers/ConeHistoryGenerator.ts';
import elementsWithSharedAdds from '../../../../helpers/elementsWithSharedAdds.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { edgeReadingOf } from '../../../../helpers/opticAnswers.ts';
import { createRng } from '../../../../helpers/seededRng.ts';

/**
 * #816 S4: at every root of a generated history, each edge selection gives the edges of a full
 * reduction that meet it, each with the reading of its own edge question, at each page size and
 * in the same order for each fold order. The store refuses the records of other edges, except
 * the ones that share an add with another edge.
 */
const SEED = 1_816;
const HISTORIES = 5;
const AMPLE = 1_000_000;
const PAGE_SIZES = [1, 2, 100];

/** `deadFirst` is the least number of selected edges whose first representative is a removed add, which a walk over live adds would lose. */
const SHAPES: ReadonlyArray<{ readonly name: string; readonly shape: ConeHistoryShape; readonly deadFirst: number }> = [
  { name: 'small dense', shape: { writers: 3, patches: 60, nodes: 2, maxOps: 4, syncChance: 0.5, presence: true }, deadFirst: 5 },
  { name: 'wide concurrent', shape: { writers: 5, patches: 80, nodes: 3, maxOps: 4, syncChance: 0.2, presence: true }, deadFirst: 0 },
  { name: 'across a block bound', shape: { writers: 3, patches: 60, nodes: 2, maxOps: 4, syncChance: 0.5, presence: true, counterBase: 1_024 - 6 }, deadFirst: 5 },
  { name: 'across a chunk bound', shape: { writers: 3, patches: 60, nodes: 2, maxOps: 4, syncChance: 0.5, presence: true, counterBase: 65_536 - 6 }, deadFirst: 5 },
  { name: 'shared adds', shape: { writers: 3, patches: 60, nodes: 2, maxOps: 4, syncChance: 0.5, presence: true, sharedAdds: true }, deadFirst: 0 },
];

/** Each label or none, with every conjunction of the generated keys and content; and a key and a label that no edge has. */
const SELECTIONS: readonly EdgeSelection[] = [
  ...[undefined, 'links', 'cites'].flatMap((label) => Array.from({ length: 16 }, (_unused, mask) => ({
    ...(label !== undefined && { label }), properties: ['title', 'score', '_content'].filter((_key, bit) => (mask & (1 << bit)) !== 0), content: (mask & 8) !== 0,
  }))).filter(({ label, properties, content }: EdgeSelectionCriteria) => label !== undefined || content === true || (properties ?? []).length > 0),
  { label: 'links', properties: ['never-written'] },
  { label: 'never-used' },
].map((criteria) => EdgeSelection.of(criteria));

type Reduced = { readonly present: ReadonlySet<string>; readonly select: (selection: EdgeSelection) => string[] };

/** The present edges of a full reduction, and those of them that meet a selection, sorted: the reference. */
function reduced(state: WarpState, edgeKeys: readonly string[]): Reduced {
  const present = new Set(edgeKeys.filter((edgeKey) => edgeVisible(state, edgeKey)));
  const shown = new Map<string, Set<string>>();
  const show = (name: string, owner: AttachmentOwnerRecord): void => {
    if (owner instanceof EdgeRecord) {
      const edgeKey = encodeEdgeKey(owner.from.toString(), owner.to.toString(), owner.typeId.toString());
      shown.set(name, (shown.get(name) ?? new Set()).add(edgeKey));
    }
  };
  state.attachmentRecords().forEach((record) => show(`property ${record.key.toString()}`, record.owner));
  ContentAttachmentProjection.fromState(state).forEach((record) => show('content', record.owner));
  const select = ({ label, properties, content }: EdgeSelection): string[] => {
    const wanted = [...properties.map((key) => `property ${key}`), ...(content ? ['content'] : [])].map((name) => shown.get(name) ?? new Set<string>());
    return [...present].filter((edgeKey) => (label === null || decodeEdgeKey(edgeKey).label === label) && wanted.every((keys) => keys.has(edgeKey))).sort();
  };
  return { present, select };
}

/** A store that reads the record of an edge only when `allowed` holds it. */
function only(store: InMemoryConeRecordStore, allowed: (edge: string) => boolean): InMemoryConeRecordStore {
  const view = store.fork();
  const read = view.readRecords.bind(view);
  view.readRecords = async (root, keys) => {
    expect(keys.filter((key) => key.family === 'edge' && !allowed(key.toString())).map(String), 'other edges read').toEqual([]);
    return await read(root, keys);
  };
  return view;
}

const keyOf = ({ from, to, label }: OpticEdgeReading): string => encodeEdgeKey(from, to, label);

type Lane = { readonly cone: ConeLaneBasis; readonly basis: ConeBasis };

const laneOf = (store: InMemoryConeRecordStore, root: ConeRoot): Lane => ({
  cone: ConeLaneBasis.ofLane({ lane: 'graph', store, feed: new MemoryConeFeed('graph') }), basis: coneBasisFixture(root, ConeFrontier.empty()),
});

async function selected(lane: Lane, selection: EdgeSelection, size: number): Promise<OpticEdgeReading[]> {
  const pager = new ConeSelectionPager({ ...lane, plan: new EdgeSelectionPlan(selection) });
  const readings: OpticEdgeReading[] = [];
  let end: PageEnd<SelectionCursor> = SelectionCursor.START;
  while (end instanceof SelectionCursor) {
    const page = pager.page(end, size, new ReadMeter(AMPLE, AMPLE));
    const before = readings.length;
    let next = await page.next();
    while (next.done !== true) {
      readings.push(next.value);
      next = await page.next();
    }
    end = next.value;
    // A page that continues is full.
    expect(readings.length - before === size || end === CompleteCoverage.INSTANCE).toBe(true);
  }
  expect(end).toBe(CompleteCoverage.INSTANCE);
  return readings;
}

/** The answer of the edge question of each key: the second reference, which reads no index. */
async function exact(lane: Lane, edgeKeys: readonly string[]): Promise<ReadonlyMap<string, OpticEdgeReading>> {
  const openContent = (): never => { throw new RangeError('an edge question opens no content'); };
  return new Map(await Promise.all(edgeKeys.map(async (edgeKey) => {
    const { from, to, label } = decodeEdgeKey(edgeKey);
    return [edgeKey, edgeReadingOf(await ConeExactReader.answer(new EdgeQuestion(from, to, label), { ...lane, openContent }))] as const;
  })));
}

type Tally = { edges: number; paged: number; deadFirst: number; shared: number };

/** True when the first representative of a present edge is a removed add: a walk over live adds would miss the edge there. */
function deadFirst(record: ConeEdgeRecord): boolean {
  const [first] = [...record.representatives()].sort((left, right) => (left.writerId < right.writerId ? -1 : 1));
  return first !== undefined && !record.liveDots().has(`${first.writerId}:${String(first.counter)}`);
}

/** Checks every selection against the reduction and the edge questions, and returns the order each one gave. */
async function checkRoot(at: { readonly store: InMemoryConeRecordStore; readonly root: ConeRoot; readonly state: WarpState; readonly edgeKeys: readonly string[] }, tally: Tally): Promise<string[][]> {
  const { store, root, state, edgeKeys } = at;
  const reference = reduced(state, edgeKeys);
  const answers = await exact(laneOf(store, root), edgeKeys);
  expect(edgeKeys.filter((edgeKey) => answers.get(edgeKey)?.present === true).sort()).toEqual([...reference.present].sort());
  const edges = new Map(store.allRecords(root).flatMap((record) => (record instanceof ConeEdgeRecord ? [[record.edgeKey, record] as const] : [])));
  const sharing = elementsWithSharedAdds(store.allRecords(root));
  tally.shared += sharing.length;
  const nodeAlive = (nodeId: string): boolean => state.nodeAlive.contains(nodeId);
  const orders: string[][] = [];
  for (const selection of SELECTIONS) {
    const matching = reference.select(selection);
    // Nothing indexes the removal of an edge, so a selection by label alone also opens the removed edges with that label.
    const labelOnly = selection.properties.length === 0 && !selection.content;
    const permitted = new Set([...sharing, ...[
      ...matching, ...(labelOnly ? [...edges.values()].filter((edge) => edge.label === selection.label && nodeAlive(edge.from) && nodeAlive(edge.to)).map((edge) => edge.edgeKey) : []),
    ].map((edgeKey) => ConeRecordKey.forEdge(edgeKey).toString())]);
    const lane = laneOf(only(store, (edge) => permitted.has(edge)), root);
    const [first = [], ...rest] = await Promise.all(PAGE_SIZES.map(async (size) => await selected(lane, selection, size)));
    const name = `${String(selection.label)} ${selection.properties.join('+')}${selection.content ? '+content' : ''}`;
    expect(first.map(keyOf).sort(), name).toEqual(matching);
    rest.forEach((readings) => expect(readings, name).toEqual(first));
    first.forEach((reading) => expect(reading, name).toEqual(answers.get(keyOf(reading))));
    tally.edges += first.length;
    tally.paged += first.length > 1 ? 1 : 0;
    tally.deadFirst += first.filter((reading) => edges.has(keyOf(reading)) && deadFirst(edges.get(keyOf(reading))!)).length;
    orders.push(first.map(keyOf));
  }
  return orders;
}

async function foldChecked(order: readonly PatchEntry[], edgeKeys: readonly string[], options: { readonly tally: Tally; readonly checks: 'at-steps' | 'at-end' }): Promise<string[][]> {
  const { tally, checks } = options;
  const store = new InMemoryConeRecordStore();
  const state = WarpState.empty();
  let root = ConeRoot.empty();
  for (const [position, entry] of order.entries()) {
    const session = new ConeFoldSession({ store, root });
    expect(await ConeFold.fold(session, entry)).toBeInstanceOf(ConeFolded);
    root = await session.commit();
    applyFast(state, entry.patch, entry.sha);
    if (checks === 'at-steps' && position % 10 === 0) {
      await checkRoot({ store, root, state, edgeKeys }, tally);
    }
  }
  return await checkRoot({ store, root, state, edgeKeys }, tally);
}

describe('edge selection oracle (#816 S4): a paged selection equals the filter of a full reduction', () => {
  it.each(SHAPES)('for every label, conjunction, page size and fold order: $name', async ({ shape, deadFirst: least }) => {
    const tally: Tally = { edges: 0, paged: 0, deadFirst: 0, shared: 0 };
    for (let run = 0; run < HISTORIES; run += 1) {
      const { chains, edgeKeys } = new ConeHistoryGenerator(SEED + run, shape).generate();
      const rng = createRng((SEED + run) ^ 0x816);
      const first = await foldChecked(interleave(rng, chains), edgeKeys, { tally, checks: 'at-steps' });
      expect(await foldChecked(interleave(rng, chains), edgeKeys, { tally, checks: 'at-end' }), `order across fold orders, seed ${String(SEED + run)}`).toEqual(first);
    }
    expect(tally.edges).toBeGreaterThan(100);
    expect(tally.paged).toBeGreaterThan(20);
    expect(tally.deadFirst).toBeGreaterThanOrEqual(least);
    expect(tally.shared > 100).toBe(shape.sharedAdds === true);
  }, 120_000);
});
