import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import CompleteCoverage from '../../../../../src/domain/api/CompleteCoverage.ts';
import NodeSelection, { type NodeSelectionCriteria } from '../../../../../src/domain/api/NodeSelection.ts';
import type OpticReading from '../../../../../src/domain/api/OpticReading.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import SelectionPhysicalGuardError from '../../../../../src/domain/errors/SelectionPhysicalGuardError.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalChunk from '../../../../../src/domain/retained/OrdinalChunk.ts';
import SelectionDirectoryAddress from '../../../../../src/domain/retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryBranch from '../../../../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryLayout from '../../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeElementPresence from '../../../../../src/domain/services/cone/ConeElementPresence.ts';
import ConeFrontier from '../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeNodeRecord from '../../../../../src/domain/services/cone/ConeNodeRecord.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import type { ConeRecord } from '../../../../../src/domain/services/cone/ConeRecord.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeSelectionPager from '../../../../../src/domain/services/read/ConeSelectionPager.ts';
import NodeSelectionPlan from '../../../../../src/domain/services/read/NodeSelectionPlan.ts';
import RecentlyKept from '../../../../../src/domain/services/read/RecentlyKept.ts';
import SelectionCursor from '../../../../../src/domain/services/read/SelectionCursor.ts';
import ReadBudgetStop from '../../../../../src/domain/services/read/ReadBudgetStop.ts';
import ReadMeter from '../../../../../src/domain/services/read/ReadMeter.ts';
import { valueByteLength } from '../../../../../src/domain/services/read/ReadingByteSize.ts';
import type { PageEnd } from '../../../../../src/domain/services/read/ReadPager.ts';
import readOperationalFailure from '../../../../../src/domain/services/read/ReadOperationalFailure.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import PropertyClear from '../../../../../src/domain/types/ops/PropertyClear.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import { foldSelection, nodeAdd, selectionEntry } from '../../../../helpers/coneSelectionFolds.ts';
import coneBasisFixture from '../../../../helpers/coneBasisFixture.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/** The pages of a node selection over persisted selection blocks (#816 S4). */
const AMPLE = 1_000_000;
const NODES = 300;
const id = (position: number): string => `n${String(position).padStart(3, '0')}`;
const set = (subject: string, key: string, value: string | null = 'x'): NodePropSet => new NodePropSet(subject, key, value);
const positions = Array.from({ length: NODES }, (_unused, position) => position);

type Fixture = { readonly store: InMemoryConeRecordStore; readonly root: ConeRoot };
type Ended = { readonly ids: string[]; readonly readings: OpticReading[]; readonly end: PageEnd<SelectionCursor> };

async function folded(...patches: readonly (readonly [writer: string, ...ops: PatchOp[]])[]): Promise<Fixture> {
  const store = new InMemoryConeRecordStore();
  return { store, root: await foldSelection(store, patches.map(([writer, ...ops]) => selectionEntry(writer, ops))) };
}

/** 300 nodes in one block: `dense` on each, `sparse` on 4 of which n008 is dead, `other` on 2 of them, `cleared` on none any more. */
async function nodes(): Promise<Fixture> {
  return await folded(
    ['w1', ...positions.flatMap((position): PatchOp[] => [nodeAdd(id(position), 'w1', position + 1), set(id(position), 'dense')])],
    ['w1', ...[7, 8, 150, 299].map((position) => set(id(position), 'sparse'))],
    ['w1', set(id(150), 'other'), set(id(151), 'other'), set(id(299), '_content', 'handle')],
    ['w1', set(id(7), 'cleared'), new PropertyClear(id(7), 'cleared')],
    ['w1', new NodeRemove(id(8), ['w1:9'])],
    ['w1', set(id(8), 'sparse')],
  );
}

function pagerOf({ store, root }: Fixture, criteria: NodeSelectionCriteria, options: { readonly guard?: number; readonly layout?: SelectionDirectoryLayout } = {}): ConeSelectionPager<OpticReading> {
  const cone = ConeLaneBasis.ofLane({ lane: 'graph', store, feed: new MemoryConeFeed('graph'), ...(options.layout === undefined ? {} : { directory: options.layout }) });
  return new ConeSelectionPager({
    cone, basis: coneBasisFixture(root, ConeFrontier.empty()), plan: new NodeSelectionPlan(NodeSelection.of(criteria)),
    ...(options.guard === undefined ? {} : { guard: { maxPhysicalRecords: options.guard } }),
  });
}

async function page(pager: ConeSelectionPager<OpticReading>, options: { readonly from?: SelectionCursor; readonly size?: number; readonly meter?: ReadMeter } = {}): Promise<Ended> {
  const { from = SelectionCursor.START, size = 1_000, meter = new ReadMeter(AMPLE, AMPLE) } = options;
  const read = pager.page(from, size, meter);
  const readings: OpticReading[] = [];
  let next = await read.next();
  while (next.done !== true) {
    readings.push(next.value);
    next = await read.next();
  }
  return { ids: readings.map(({ subject }) => subject), readings, end: next.value };
}

/** Every page of `size`, each as its node ids. */
async function pages(pager: ConeSelectionPager<OpticReading>, size: number): Promise<string[][]> {
  const all: string[][] = [];
  let from: PageEnd<SelectionCursor> = SelectionCursor.START;
  while (from instanceof SelectionCursor) {
    const { ids, end }: Ended = await page(pager, { from, size });
    all.push(ids);
    from = end;
  }
  expect(from).toBe(CompleteCoverage.INSTANCE);
  return all;
}

/** Makes the store refuse a node record outside `allowed` and record the keys of every read, by family. */
function watch({ store }: Fixture, allowed: readonly string[]): string[] {
  const permitted = new Set(allowed.map((nodeId) => ConeRecordKey.forNode(nodeId).toString()));
  const read = store.readRecords.bind(store);
  const opened: string[] = [];
  store.readRecords = async (root, keys) => {
    const forbidden = keys.filter((key) => key.family === 'node' && !permitted.has(key.toString()));
    if (forbidden.length > 0) {
      throw new RangeError(`read of a nonmatching node: ${forbidden.join(', ')}`);
    }
    opened.push(...keys.map((key) => key.family));
    return await read(root, keys);
  };
  return opened;
}

const count = (opened: readonly string[], family: string): number => opened.filter((name) => name === family).length;

/** The store with `replaced` in place of the records at their keys, and without the records that `dropped` names. */
async function damaged({ store, root }: Fixture, change: { readonly replaced?: readonly ConeRecord[]; readonly dropped?: (record: ConeRecord) => boolean }): Promise<Fixture> {
  const { replaced = [], dropped = () => false } = change;
  const copy = new InMemoryConeRecordStore();
  const kept = store.allRecords(root).filter((record) => !dropped(record));
  expect(kept.length < store.allRecords(root).length || replaced.length > 0).toBe(true);
  return { store: copy, root: await copy.writeRecords(ConeRoot.empty(), [...kept, ...replaced]) };
}

const isBlock = (record: ConeRecord, index: SelectionIndex): boolean => record instanceof OrdinalBitmapBlock && record.index.equals(index);

describe('ConeSelectionPager over nodes: opens only what the selection needs (#816 S4)', () => {
  it.each([
    { name: 'one sparse key', criteria: { properties: ['sparse'] }, ids: [7, 150, 299], blocks: 2, dots: 2 },
    { name: 'a dense and a sparse key', criteria: { properties: ['dense', 'sparse'] }, ids: [7, 150, 299], blocks: 3, dots: 2 },
    { name: 'two sparse keys', criteria: { properties: ['sparse', 'other'] }, ids: [150], blocks: 3, dots: 1 },
    { name: 'a key and content', criteria: { properties: ['sparse'], content: true }, ids: [299], blocks: 3, dots: 1 },
    { name: 'content alone', criteria: { content: true }, ids: [299], blocks: 2, dots: 1 },
    { name: 'a key on every node', criteria: { properties: ['dense'] }, ids: positions.filter((position) => position !== 8), blocks: 2, dots: 6 },
    { name: 'a key that every node cleared', criteria: { properties: ['cleared', 'dense'] }, ids: [], blocks: 1, dots: 0 },
    { name: 'a key that every node cleared, alone', criteria: { properties: ['cleared'] }, ids: [], blocks: 1, dots: 0 },
    { name: 'a key that no node has', criteria: { properties: ['absent', 'dense'] }, ids: [], blocks: 1, dots: 0 },
    { name: 'a key that no node has, alone', criteria: { properties: ['absent'] }, ids: [], blocks: 1, dots: 0 },
    // A step takes up to 64 adds and reads their address pages, so the 299 adds of `dense` take 5 steps, and one step reads two pages.
  ])('$name reads $blocks blocks and $dots address pages, and only the records of its nodes', async ({ criteria, ids, blocks, dots }) => {
    const fixture = await nodes();
    const opened = watch(fixture, ids.map(id));
    const result = await page(pagerOf(fixture, criteria));
    expect(result).toMatchObject({ ids: ids.map(id), end: CompleteCoverage.INSTANCE });
    // The two directory roots, then the blocks: the same family.
    expect([count(opened, 'selection'), count(opened, 'dot'), count(opened, 'node')]).toEqual([2 + blocks, dots, ids.length]);
    expect(opened).toHaveLength(2 + blocks + dots + ids.length);
  });

  it('is refused by that store when it opens a node outside the selection', async () => {
    const fixture = await nodes();
    watch(fixture, [id(7)]);
    await expect(page(pagerOf(fixture, { properties: ['sparse'] }))).rejects.toThrow('read of a nonmatching node');
  });

  it('opens no more nodes than a small page and one more need', async () => {
    const fixture = await nodes();
    const opened = watch(fixture, positions.map(id));
    expect((await page(pagerOf(fixture, { properties: ['dense'] }), { size: 5 })).ids).toEqual(positions.slice(0, 5).map(id));
    expect(count(opened, 'node')).toBe(6);
  });

  it('answers an empty, complete page for a graph with no property', async () => {
    const fixture = await folded(['w1', nodeAdd('a', 'w1', 1)]);
    expect(await page(pagerOf(fixture, { properties: ['title'] }))).toMatchObject({ ids: [], end: CompleteCoverage.INSTANCE });
  });

  it('selects across blocks, chunks and segments of two writers, in writer and counter order', async () => {
    const counters = [1_023, 1_024, 65_535, 65_536, 70_000];
    const fixture = await folded(...['w2', 'w1'].map((writer) => [writer, ...counters.flatMap((counter) => {
      const subject = `${writer}-${String(counter)}`;
      return [nodeAdd(subject, writer, counter), set(subject, 'title'), ...(counter === 1_024 ? [] : [set(subject, 'owner')])];
    })] as const));
    const expected = ['w1', 'w2'].flatMap((writer) => counters.filter((counter) => counter !== 1_024).map((counter) => `${writer}-${String(counter)}`));
    const opened = watch(fixture, expected);
    const pager = pagerOf(fixture, { properties: ['title', 'owner'] });
    // One page over 4 chunks opens the records of the 8 selected nodes and the address pages of their adds, and no other.
    // Selection: 2 roots, then `owner`, `title` and `live` at each of the 8 positions with a member, and `owner` alone at the 2 of add 1,024.
    expect((await page(pager)).ids).toEqual(expected);
    expect([count(opened, 'selection'), count(opened, 'dot'), count(opened, 'node'), opened.length]).toEqual([2 + 8 * 3 + 2, 8, 8, 44]);
    for (const size of [1, 3, 8, 9]) {
      expect((await pages(pager, size)).flat(), `page size ${String(size)}`).toEqual(expected);
    }
  });

  it('starts a resumed page at the block of its cursor', async () => {
    const fixture = await folded(['w1', ...[1, 2_000, 2_001].flatMap((counter) => [nodeAdd(String(counter), 'w1', counter), set(String(counter), 'title')])]);
    const opened = watch(fixture, ['2000', '2001']);
    const from = SelectionCursor.past(GraphOrdinal.fromDot('node', new Dot('w1', 2_000)), '2000');
    expect((await page(pagerOf(fixture, { properties: ['title'] }), { from })).ids).toEqual(['2001']);
    // The two roots, and the title and live block of one position.
    expect(count(opened, 'selection')).toBe(4);
  });

  it('selects through a directory of more than 256 chunks, and a resumed page opens only its part', async () => {
    const writers = Array.from({ length: 300 }, (_unused, position) => `w${String(position).padStart(3, '0')}`);
    const fixture = await folded(...writers.map((writer, position) =>
      [writer, nodeAdd(writer, writer, 1), set(writer, 'title'), ...(position % 100 === 99 ? [set(writer, 'rare')] : [])] as const));
    expect(fixture.store.allRecords(fixture.root).some((record) => record instanceof SelectionDirectoryBranch)).toBe(true);
    const opened = watch(fixture, ['w099', 'w199', 'w299']);
    const pager = pagerOf(fixture, { properties: ['rare', 'title'] });
    expect(await pages(pager, 1)).toEqual([['w099'], ['w199'], ['w299']]);
    opened.length = 0;
    const last = await page(pager, { from: SelectionCursor.past(GraphOrdinal.fromDot('node', new Dot('w298', 1)), 'w298') });
    expect(last.ids).toEqual(['w299']);
    expect(count(opened, 'selection')).toBeLessThan(40);
  });
});

describe('ConeSelectionPager over nodes: selects each live node once (#816 S4)', () => {
  it('emits a node with several live adds at its first live add, across pages', async () => {
    const fixture = await folded(
      ['w1', nodeAdd('a', 'w1', 1), nodeAdd('b', 'w1', 2), nodeAdd('a', 'w1', 3), set('a', 'title'), set('b', 'title')],
      ['w2', nodeAdd('a', 'w2', 1), nodeAdd('b', 'w2', 2)],
      ['w1', new NodeRemove('a', ['w1:1']), set('a', 'title')],
    );
    expect(await pages(pagerOf(fixture, { properties: ['title'] }), 1)).toEqual([['b'], ['a']]);
  });

  it('selects a property set to null, and not a cleared one', async () => {
    const fixture = await folded(['w1', nodeAdd('a', 'w1', 1), set('a', 'title', null), nodeAdd('b', 'w1', 2), set('b', 'title'), new PropertyClear('b', 'title')]);
    expect((await page(pagerOf(fixture, { properties: ['title'] }))).ids).toEqual(['a']);
  });

  it('decides from the records when two nodes tagged one dot (#1022), and resumes between them', async () => {
    const fixture = await folded(
      ['w1', ...['c', 'a', 'b'].map((subject) => nodeAdd(subject, 'w1', 1))],
      ['w1', set('a', 'title'), set('b', 'owner'), set('c', 'title')],
    );
    expect((await page(pagerOf(fixture, { properties: ['title', 'owner'] }))).ids).toEqual([]);
    expect(await pages(pagerOf(fixture, { properties: ['title'] }), 1)).toEqual([['a'], ['c']]);
  });
});

describe('ConeSelectionPager over nodes: work on a node that was added again many times (#816 S4)', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  /** `hot` with `adds` live adds, and `next` after them. */
  async function readded(adds: number): Promise<Fixture> {
    return await folded(
      ['w1', ...Array.from({ length: adds }, (_unused, position) => nodeAdd('hot', 'w1', position + 1)), set('hot', 'title')],
      ['w2', nodeAdd('next', 'w2', 1), set('next', 'title')],
    );
  }

  it.each([1, 64])('decides each node once, and asks for few records, at page size %i and at each number of adds', async (size) => {
    const scans: number[] = [];
    const asked: number[] = [];
    for (const adds of [300, 900]) {
      const fixture = await readded(adds);
      const opened = watch(fixture, ['hot', 'next']);
      using presence = vi.spyOn(ConeElementPresence, 'of');
      using live = vi.spyOn(ConeNodeRecord.prototype, 'liveDots');
      const { ids, end } = await page(pagerOf(fixture, { properties: ['title'] }), { size });
      expect(ids).toEqual(size === 1 ? ['hot'] : ['hot', 'next']);
      expect(end === CompleteCoverage.INSTANCE).toBe(size === 64);
      expect([presence.mock.calls.length, count(opened, 'node')]).toEqual([2, 2]);
      scans.push(live.mock.calls.length);
      asked.push(opened.length);
    }
    // Whole-record scans do not grow with the adds. Records grow by the address pages: one for each step of up to 64 adds.
    expect(scans[1]).toBe(scans[0]);
    expect(asked[0]).toBeLessThan(25);
    expect(asked[1]).toBeLessThan(40);
  });

  it('keeps what was used last, within a weight, and always what was kept last', () => {
    const kept = new RecentlyKept<string>(4);
    const held = (): string[] => ['a', 'b', 'c', 'd'].filter((id) => kept.recall(id) !== null);
    kept.keep('a', 'A', 2);
    kept.keep('b', 'B', 2);
    expect(kept.recall('a')).toBe('A');
    kept.keep('c', 'C', 2);
    expect(held()).toEqual(['a', 'c']);
    kept.keep('d', 'D', 6);
    expect(held()).toEqual(['d']);
    kept.keep('a', 'A', 2);
    expect(held()).toEqual(['a']);
  });
});

describe('ConeSelectionPager over nodes: accounting (#816 S4)', () => {
  const reading = (subject: string): number => valueByteLength({ subject, present: true });

  it('charges one record and the canonical bytes of each reading, and nothing for the rest', async () => {
    const meter = new ReadMeter(AMPLE, AMPLE);
    const { ids } = await page(pagerOf(await nodes(), { properties: ['sparse'] }), { meter });
    expect([meter.spent, meter.bytes]).toEqual([3, ids.reduce((sum, subject) => sum + reading(subject), 0)]);
  });

  it('stops at the record or byte budget after the last reading it paid for, and resumes there', async () => {
    const pager = pagerOf(await nodes(), { properties: ['sparse'] });
    for (const meter of [new ReadMeter(1, AMPLE), new ReadMeter(AMPLE, reading(id(7)))]) {
      const { ids, end } = await page(pager, { meter });
      expect(ids).toEqual([id(7)]);
      assert(ReadBudgetStop.stopped(end), 'the page stops at its budget');
      expect((await page(pager, { from: end.resume })).ids).toEqual([id(150), id(299)]);
    }
  });

  it('completes a full page when no node follows, also with no budget left', async () => {
    const pager = pagerOf(await nodes(), { properties: ['sparse'] });
    const meter = new ReadMeter(3, AMPLE);
    expect(await page(pager, { size: 3, meter })).toMatchObject({ ids: [id(7), id(150), id(299)], end: CompleteCoverage.INSTANCE });
  });

  it('reads nothing more after a cancel, at each step', async () => {
    const fixture = await nodes();
    for (let allowed = 0; allowed < 5; allowed += 1) {
      const { store } = fixture;
      let asked = 0;
      const before = store.recordReads;
      const meter = new ReadMeter(AMPLE, AMPLE, () => { asked += 1; return asked > allowed; });
      const { ids, end } = await page(pagerOf(fixture, { properties: ['sparse'] }), { meter });
      expect(ids).toEqual([]);
      expect(end).toBeInstanceOf(ReadBudgetStop);
      expect(store.recordReads - before).toBe([0, 2, 3, 4, 6][allowed]);
    }
  });

  it('fails a page at its internal record limit, with a cause and no count', async () => {
    const fixture = await nodes();
    // Two roots, two blocks, two address pages and three nodes.
    expect((await page(pagerOf(fixture, { properties: ['sparse'] }, { guard: 9 }))).ids).toHaveLength(3);
    await expect(page(pagerOf(fixture, { properties: ['sparse'] }, { guard: 8 }))).rejects.toBeInstanceOf(SelectionPhysicalGuardError);
    const refusal = new SelectionPhysicalGuardError();
    expect(refusal).toMatchObject({ code: 'E_SELECTION_PHYSICAL_GUARD' });
    expect(readOperationalFailure(refusal, 'reading')).toBe('selection-physical-guard-exceeded');
  });
});

describe('ConeSelectionPager over nodes: refuses a damaged index (#816 S4)', () => {
  const sparse = SelectionIndex.property('sparse');
  const chunk = OrdinalChunk.of(GraphOrdinal.fromDot('node', new Dot('w1', 1)), SelectionGeometry.chunks());
  const block = (index: SelectionIndex, offsets: readonly number[]): OrdinalBitmapBlock => new OrdinalBitmapBlock({ index, chunk, block: 0, offsets });
  const isNode = (record: ConeRecord, nodeId: string): boolean => record instanceof ConeNodeRecord && record.nodeId === nodeId;

  it.each([
    { name: 'no liveness block under the members', message: 'Presence block has members at a position without a liveness block', change: { dropped: (record: ConeRecord) => isBlock(record, LIVENESS_INDEX) } },
    { name: 'a member whose node does not show the key', message: 'Selection index names an add that no record supports', change: { replaced: [block(sparse, [8, 10])] } },
    { name: 'a live bit of a dead add', message: 'Selection index names an add that no record supports', change: { replaced: [block(LIVENESS_INDEX, [9])] } },
    { name: 'a member that no address page names', message: 'Selection index names a member its address page does not resolve', change: { replaced: [block(sparse, [900]), block(LIVENESS_INDEX, [900])] } },
    { name: 'a member whose node record is absent', message: 'Selection index names an element whose record is absent', change: { dropped: (record: ConeRecord) => isNode(record, id(150)) } },
  ])('refuses $name', async ({ message, change }) => {
    const pager = pagerOf(await damaged(await nodes(), change), { properties: ['sparse'] });
    await expect(page(pager)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message });
  });

  it.each(['hash', 'ordinal'] as const)('refuses a directory without its %s root', async (order) => {
    const root = SelectionDirectoryAddress.root({ index: sparse, set: 'node' }, SelectionDirectoryLayout.CURRENT, order).key();
    const fixture = await damaged(await nodes(), { dropped: (record) => record.key().equals(root) });
    await expect(page(pagerOf(fixture, { properties: ['sparse'] }))).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
  });

  it('refuses a cursor that the directory does not list', async () => {
    const from = SelectionCursor.past(GraphOrdinal.fromDot('node', new Dot('zed', 1)), 'zed');
    await expect(page(pagerOf(await nodes(), { properties: ['sparse'] }), { from })).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT', message: 'Node selection cursor names a missing directory chunk',
    });
  });

  it('refuses a cursor without an ordinal or an element id', () => {
    const add = new Dot('w1', 1);
    // @ts-expect-error A cursor takes an ordinal, not an add
    expect(() => SelectionCursor.past(add, 'a')).toThrow(ConeRecordError);
    expect(() => SelectionCursor.past(GraphOrdinal.fromDot('node', add), '')).toThrow(ConeRecordError);
  });
});
