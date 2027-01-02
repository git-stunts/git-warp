import { afterEach, describe, expect, it, vi } from 'vitest';
import CompleteCoverage from '../../../../../src/domain/api/CompleteCoverage.ts';
import EdgeSelection, { type EdgeSelectionCriteria } from '../../../../../src/domain/api/EdgeSelection.ts';
import type OpticEdgeReading from '../../../../../src/domain/api/OpticEdgeReading.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import SelectionPhysicalGuardError from '../../../../../src/domain/errors/SelectionPhysicalGuardError.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import OrdinalChunk from '../../../../../src/domain/retained/OrdinalChunk.ts';
import SelectionDirectoryAddress from '../../../../../src/domain/retained/SelectionDirectoryAddress.ts';
import SelectionDirectoryLayout from '../../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeDotPage from '../../../../../src/domain/services/cone/ConeDotPage.ts';
import ConeEdgeRecord from '../../../../../src/domain/services/cone/ConeEdgeRecord.ts';
import ConeFrontier from '../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import type { ConeRecord } from '../../../../../src/domain/services/cone/ConeRecord.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import { encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import ConeSelectionPager from '../../../../../src/domain/services/read/ConeSelectionPager.ts';
import EdgeSelectionPlan from '../../../../../src/domain/services/read/EdgeSelectionPlan.ts';
import { valueByteLength } from '../../../../../src/domain/services/read/ReadingByteSize.ts';
import ReadBudgetStop from '../../../../../src/domain/services/read/ReadBudgetStop.ts';
import ReadMeter from '../../../../../src/domain/services/read/ReadMeter.ts';
import type { PageEnd } from '../../../../../src/domain/services/read/ReadPager.ts';
import SelectionCursor from '../../../../../src/domain/services/read/SelectionCursor.ts';
import EdgePropSet from '../../../../../src/domain/types/ops/EdgePropSet.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import coneBasisFixture from '../../../../helpers/coneBasisFixture.ts';
import { edgeAdd, foldSelection, nodeAdd, selectionEntry } from '../../../../helpers/coneSelectionFolds.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/** The pages of an edge selection over persisted selection blocks (#816 S4). An edge is named by its `to` node. */
const AMPLE = 1_000_000;
const LABEL = 'links';

type Fixture = { readonly store: InMemoryConeRecordStore; readonly root: ConeRoot };
type Ended = { readonly ids: string[]; readonly end: PageEnd<SelectionCursor> };

const link = (to: string, writer: string, counter: number, label = LABEL): PatchOp => edgeAdd('hub', to, label, new Dot(writer, counter));
const set = (to: string, key: string, label = LABEL): PatchOp => new EdgePropSet({ from: 'hub', to, label, key, value: 'x' });
const unlink = (to: string, ...observedDots: string[]): PatchOp => new EdgeRemove({ from: 'hub', to, label: LABEL, observedDots });
const edgeKey = (to: string, label = LABEL): string => encodeEdgeKey('hub', to, label);

async function folded(...patches: readonly (readonly [writer: string, ...ops: PatchOp[]])[]): Promise<Fixture> {
  const store = new InMemoryConeRecordStore();
  return { store, root: await foldSelection(store, patches.map(([writer, ...ops]) => selectionEntry(writer, ops))) };
}

/**
 * `hub` links to a, b, c, d and gone, and cites a. a, b, d and gone have `since`; the link to d is
 * removed; the node gone is removed; b also has `kind`, and a content attachment.
 */
async function edges(): Promise<Fixture> {
  return await folded(
    ['w1', ...['hub', 'a', 'b', 'c', 'd', 'gone'].map((nodeId, position) => nodeAdd(nodeId, 'w1', position + 1))],
    ['w1', ...['a', 'b', 'c', 'd', 'gone'].map((to, position) => link(to, 'w1', position + 7)), link('a', 'w1', 12, 'cites')],
    ['w1', ...['a', 'b', 'd', 'gone'].map((to) => set(to, 'since')), set('b', 'kind'), set('b', '_content'), set('a', 'kind', 'cites')],
    ['w1', unlink('d', 'w1:10'), new NodeRemove('gone', ['w1:6'])],
  );
}

function pagerOf({ store, root }: Fixture, criteria: EdgeSelectionCriteria, guard?: number): ConeSelectionPager<OpticEdgeReading> {
  const cone = ConeLaneBasis.ofLane({ lane: 'graph', store, feed: new MemoryConeFeed('graph') });
  return new ConeSelectionPager({
    cone, basis: coneBasisFixture(root, ConeFrontier.empty()), plan: new EdgeSelectionPlan(EdgeSelection.of(criteria)),
    ...(guard === undefined ? {} : { guard: { maxPhysicalRecords: guard } }),
  });
}

async function page(pager: ConeSelectionPager<OpticEdgeReading>, options: { readonly from?: SelectionCursor; readonly size?: number; readonly meter?: ReadMeter } = {}): Promise<Ended> {
  const { from = SelectionCursor.START, size = 1_000, meter = new ReadMeter(AMPLE, AMPLE) } = options;
  const read = pager.page(from, size, meter);
  const ids: string[] = [];
  let next = await read.next();
  while (next.done !== true) {
    ids.push(`${next.value.label}:${next.value.to}`);
    next = await read.next();
  }
  return { ids, end: next.value };
}

/** Every page of `size`, each as the labels and `to` nodes of its edges. */
async function pages(pager: ConeSelectionPager<OpticEdgeReading>, size: number): Promise<string[][]> {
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

/** Makes the store refuse an edge record outside `allowed`, and records the family of every key it reads. */
function watch({ store }: Fixture, allowed: readonly string[]): string[] {
  const permitted = new Set(allowed.map((key) => ConeRecordKey.forEdge(key).toString()));
  const read = store.readRecords.bind(store);
  const opened: string[] = [];
  store.readRecords = async (root, keys) => {
    const forbidden = keys.filter((key) => key.family === 'edge' && !permitted.has(key.toString()));
    if (forbidden.length > 0) {
      throw new RangeError(`read of another edge: ${forbidden.join(', ')}`);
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

describe('ConeSelectionPager over edges: it opens only what the selection needs (#816 S4)', () => {
  it.each([
    { name: 'a label and a key', criteria: { label: LABEL, properties: ['since'] }, ids: ['links:a', 'links:b'], opened: ['a', 'b'], blocks: 2, nodes: 4 },
    { name: 'a label and two keys', criteria: { label: LABEL, properties: ['since', 'kind'] }, ids: ['links:b'], opened: ['b'], blocks: 3, nodes: 2 },
    { name: 'a label and content', criteria: { label: LABEL, content: true }, ids: ['links:b'], opened: ['b'], blocks: 2, nodes: 2 },
    { name: 'a key of any label', criteria: { properties: ['since'] }, ids: ['links:a', 'links:b'], opened: ['a', 'b'], blocks: 1, nodes: 4 },
    { name: 'a label that no edge has', criteria: { label: 'none', properties: ['since'] }, ids: [], opened: [], blocks: 0, nodes: 0 },
    { name: 'a label alone, with the removed edge', criteria: { label: LABEL }, ids: ['links:a', 'links:b', 'links:c'], opened: ['a', 'b', 'c', 'd'], blocks: 1, nodes: 6 },
  ])('$name', async ({ criteria, ids, opened, blocks, nodes }) => {
    const fixture = await edges();
    // The edge to the removed node is never in the list, and the store refuses its record.
    const families = watch(fixture, opened.map((to) => edgeKey(to)));
    expect(await page(pagerOf(fixture, criteria))).toMatchObject({ ids, end: CompleteCoverage.INSTANCE });
    // The two directory roots, then the blocks: the same family. `hub` is read once.
    expect([count(families, 'selection'), count(families, 'edge'), count(families, 'node')]).toEqual([2 + blocks, opened.length, nodes]);
  });

  it('opens only the matching edges of a label across three chunks', async () => {
    const targets = [['a', 65_535], ['b', 65_536], ['c', 131_072]] as const;
    const fixture = await folded(
      ['w1', ...['hub', 'a', 'b', 'c'].map((nodeId, position) => nodeAdd(nodeId, 'w1', position + 1)), ...targets.map(([to, counter]) => link(to, 'w1', counter))],
      ['w1', set('a', 'since'), set('c', 'since')],
    );
    const opened = watch(fixture, ['a', 'c'].map((to) => edgeKey(to)));
    expect((await page(pagerOf(fixture, { label: LABEL, properties: ['since'] }))).ids).toEqual(['links:a', 'links:c']);
    // The two roots, and the label and `since` block of each chunk; the address page, the edge and the nodes of each match.
    expect([count(opened, 'selection'), count(opened, 'dot'), count(opened, 'edge'), count(opened, 'node'), opened.length]).toEqual([2 + 6, 2, 2, 3, 15]);
  });

  it('is refused by that store when it opens an edge outside the selection', async () => {
    const fixture = await edges();
    watch(fixture, [edgeKey('a')]);
    await expect(page(pagerOf(fixture, { properties: ['since'] }))).rejects.toThrow('read of another edge');
  });

  it('opens no more edges than a small page and one more need', async () => {
    const targets = Array.from({ length: 100 }, (_unused, position) => `t${String(position)}`);
    const fixture = await folded(['w1', nodeAdd('hub', 'w1', 1), ...targets.flatMap((to, position) => [nodeAdd(to, 'w1', position + 2), link(to, 'w1', position + 200)])]);
    const opened = watch(fixture, targets.map((to) => edgeKey(to)));
    expect((await page(pagerOf(fixture, { label: LABEL }), { size: 5 })).ids).toHaveLength(5);
    expect([count(opened, 'edge'), count(opened, 'node')]).toEqual([6, 7]);
  });
});

describe('ConeSelectionPager over edges: it selects each present edge once (#816 S4)', () => {
  it('emits an edge of several writers at its first representative, also when that add is removed', async () => {
    const fixture = await folded(
      ['w1', nodeAdd('hub', 'w1', 1), nodeAdd('a', 'w1', 2), nodeAdd('b', 'w1', 3), link('a', 'w1', 4), link('b', 'w1', 5)],
      ['w2', link('b', 'w2', 1), link('a', 'w2', 2)],
      ['w3', link('a', 'w3', 1)],
      ['w1', unlink('a', 'w1:4')],
      ['w3', set('a', 'since'), set('b', 'since')],
    );
    for (const criteria of [{ label: LABEL }, { properties: ['since'] }]) {
      expect(await pages(pagerOf(fixture, criteria), 1)).toEqual([['links:a'], ['links:b']]);
      expect((await page(pagerOf(fixture, criteria))).ids).toEqual(['links:a', 'links:b']);
    }
  });

  it('decides from the key and the records when edges tagged one dot (#1022), and resumes between them', async () => {
    const fixture = await folded(
      ['w1', ...['hub', 'a', 'b', 'c'].map((nodeId, position) => nodeAdd(nodeId, 'w1', position + 1))],
      ['w1', ...['c', 'a', 'b'].map((to) => link(to, 'w1', 9)), link('a', 'w1', 9, 'cites')],
      ['w1', set('a', 'since'), set('c', 'since'), set('b', 'kind'), set('a', 'kind', 'cites')],
    );
    // The edge with the other label is ruled out by its key.
    watch(fixture, ['a', 'b', 'c'].map((to) => edgeKey(to)));
    expect(await pages(pagerOf(fixture, { label: LABEL, properties: ['since'] }), 1)).toEqual([['links:a'], ['links:c']]);
    expect((await page(pagerOf(fixture, { label: LABEL, properties: ['since', 'kind'] }))).ids).toEqual([]);
  });

  it.each([{ content: true }, { properties: ['_content'] }])('reads past an add whose key bit is of an edge with another label (#1022): %o', async (criteria) => {
    // The label bit at the add is of `links`, and the content bits are of `cites`.
    const history = [nodeAdd('hub', 'w1', 1), link('hub', 'w1', 3, 'cites'), link('hub', 'w1', 3)];
    const fixture = await folded(['w1', ...history, set('hub', '_content', 'cites')]);
    expect(await page(pagerOf(fixture, { label: LABEL, ...criteria }))).toEqual({ ids: [], end: CompleteCoverage.INSTANCE });
    expect((await page(pagerOf(fixture, { label: 'cites', ...criteria }))).ids).toEqual(['cites:hub']);
    expect((await page(pagerOf(fixture, criteria))).ids).toEqual(['cites:hub']);
  });

  it('selects a self-loop, and one edge for each label', async () => {
    const fixture = await folded(['w1', nodeAdd('hub', 'w1', 1), link('hub', 'w1', 2), link('hub', 'w1', 3, 'cites'), set('hub', 'since'), set('hub', 'since', 'cites')]);
    expect((await page(pagerOf(fixture, { properties: ['since'] }))).ids).toEqual(['links:hub', 'cites:hub']);
    expect((await page(pagerOf(fixture, { label: 'cites' }))).ids).toEqual(['cites:hub']);
  });
});

describe('ConeSelectionPager over edges: its work follows the members (#816 S4)', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  type Work = { readonly ids: number; readonly records: number; readonly scans: number };

  /** What one read asked for: records, and scans of a whole edge record. */
  async function work(fixture: Fixture, criteria: EdgeSelectionCriteria, size: number): Promise<Work> {
    using scans = vi.spyOn(ConeEdgeRecord.prototype, 'representatives');
    const { store } = fixture;
    const before = store.recordReads;
    const { ids } = await page(pagerOf(fixture, criteria), { size });
    return { ids: ids.length, records: store.recordReads - before, scans: scans.mock.calls.length };
  }

  it.each([1, 64])('does the same work however often one writer added an edge again, at page size %i', async (size) => {
    const measured: Work[] = [];
    for (const adds of [300, 900]) {
      const fixture = await folded(
        ['w1', nodeAdd('hub', 'w1', 1), nodeAdd('a', 'w1', 2), nodeAdd('b', 'w1', 3), ...Array.from({ length: adds }, (_unused, position) => link('a', 'w1', position + 10))],
        ['w2', link('b', 'w2', 1)],
      );
      measured.push(await work(fixture, { label: LABEL }, size));
    }
    expect(measured[0]).toMatchObject({ ids: size === 1 ? 1 : 2, scans: 2 });
    expect(measured[1]).toEqual(measured[0]);
  });

  it('reads each edge and node once when every one of many writers added every edge', async () => {
    const targets = Array.from({ length: 20 }, (_unused, position) => `t${String(position)}`);
    const measured: number[] = [];
    for (const writers of [10, 30]) {
      const fixture = await folded(
        ['w', nodeAdd('hub', 'w', 1), ...targets.map((to, position) => nodeAdd(to, 'w', position + 2))],
        ...Array.from({ length: writers }, (_unused, writer) => {
          const name = `w${String(writer).padStart(2, '0')}`;
          return [name, ...targets.map((to, position) => link(to, name, position + 1))] as const;
        }),
      );
      const opened = watch(fixture, targets.map((to) => edgeKey(to)));
      expect(await work(fixture, { label: LABEL }, 100)).toMatchObject({ ids: 20, scans: 20 });
      expect([count(opened, 'edge'), count(opened, 'node')]).toEqual([20, 21]);
      measured.push(opened.length);
    }
    // One block and one address page for each writer, and the directory.
    expect((measured[1] ?? 0) - (measured[0] ?? 0)).toBeLessThan(20 * 4);
  });

  it.each([{ label: LABEL }, { properties: ['since'] }])('reads in proportion to the edges of removed nodes that it steps over, at page size 1: %o', async (criteria) => {
    const records: number[] = [];
    for (const lost of [100, 200]) {
      const names = Array.from({ length: lost }, (_unused, position) => `x${String(position)}`);
      const fixture = await folded(
        ['w1', nodeAdd('hub', 'w1', 1), nodeAdd('a', 'w1', 2), ...names.flatMap((to, position) => [link(to, 'w1', position + 3), set(to, 'since')]), link('a', 'w1', 900), set('a', 'since')],
      );
      watch(fixture, [edgeKey('a')]);
      const spent = await work(fixture, criteria, 1);
      expect(spent).toMatchObject({ ids: 1, scans: 1 });
      records.push(spent.records);
    }
    // Each lost edge costs the record of its node, and nothing for the edge.
    expect((records[1] ?? 0) - (records[0] ?? 0)).toBeLessThan(100 * 1.2);
  });
});

describe('ConeSelectionPager over edges: accounting (#816 S4)', () => {
  const bytes = (to: string): number => valueByteLength({ from: 'hub', to, label: LABEL, present: true });

  it('charges one record and the canonical bytes of each reading, and stops and resumes at a budget', async () => {
    const pager = pagerOf(await edges(), { label: LABEL });
    const meter = new ReadMeter(AMPLE, AMPLE);
    await page(pager, { meter });
    expect([meter.spent, meter.bytes]).toEqual([3, bytes('a') + bytes('b') + bytes('c')]);
    for (const small of [new ReadMeter(1, AMPLE), new ReadMeter(AMPLE, bytes('a'))]) {
      const { ids, end } = await page(pager, { meter: small });
      expect(ids).toEqual(['links:a']);
      expect(end).toBeInstanceOf(ReadBudgetStop);
      expect(ReadBudgetStop.stopped(end) && (await page(pager, { from: end.resume })).ids).toEqual(['links:b', 'links:c']);
    }
  });

  it('reads nothing more after a cancel, at each step', async () => {
    const fixture = await edges();
    // The roots, the label block, the property block, the address page, the nodes, and then the edges.
    for (const [allowed, records] of [0, 2, 3, 4, 5, 9].entries()) {
      let asked = 0;
      const before = fixture.store.recordReads;
      const meter = new ReadMeter(AMPLE, AMPLE, () => { asked += 1; return asked > allowed; });
      const { ids, end } = await page(pagerOf(fixture, { label: LABEL, properties: ['since'] }), { meter });
      expect(ids).toEqual([]);
      expect(end).toBeInstanceOf(ReadBudgetStop);
      expect(fixture.store.recordReads - before).toBe(records);
    }
  });

  it('fails a page at its internal record limit', async () => {
    const fixture = await edges();
    // Two roots, two blocks, one address page, four nodes and two edges.
    expect((await page(pagerOf(fixture, { label: LABEL, properties: ['since'] }, 11))).ids).toHaveLength(2);
    await expect(page(pagerOf(fixture, { label: LABEL, properties: ['since'] }, 10))).rejects.toBeInstanceOf(SelectionPhysicalGuardError);
  });
});

describe('ConeSelectionPager over edges: it refuses a damaged index (#816 S4)', () => {
  const byLabel = SelectionIndex.label(LABEL);
  const since = SelectionIndex.property('since');
  const chunk = OrdinalChunk.of(GraphOrdinal.fromDot('edge', new Dot('w1', 7)), SelectionGeometry.chunks());
  const block = (index: SelectionIndex, offsets: readonly number[]): OrdinalBitmapBlock => new OrdinalBitmapBlock({ index, chunk, block: 0, offsets });
  const isBlock = (record: ConeRecord, index: SelectionIndex): boolean => record instanceof OrdinalBitmapBlock && record.index.equals(index);

  it.each([
    { name: 'no block where the label directory marks one', message: 'Selection directory marks a block whose record has no members', change: { dropped: (record: ConeRecord) => isBlock(record, byLabel) } },
    { name: 'an empty block where the label directory marks one', message: 'Selection directory marks a block whose record has no members', change: { replaced: [block(byLabel, [])] } },
    { name: 'a member whose edge does not show the key', message: 'Selection index names an add that no record supports', change: { replaced: [block(since, [9])] } },
    { name: 'a member whose edge has another label', message: 'Selection index names an add that no record supports', change: { replaced: [block(byLabel, [12]), block(since, [12])] } },
    { name: 'a member that no address page names', message: 'Selection index names a member its address page does not resolve', change: { replaced: [block(byLabel, [900]), block(since, [900])] } },
    { name: 'no address page', message: 'Selection index names a member its address page does not resolve', change: { dropped: (record: ConeRecord) => record instanceof ConeDotPage && record.set === 'edge' } },
    { name: 'a member whose edge record is absent', message: 'Selection index names an element whose record is absent', change: { dropped: (record: ConeRecord) => record instanceof ConeEdgeRecord && record.to === 'b' } },
  ])('refuses $name', async ({ message, change }) => {
    const pager = pagerOf(await damaged(await edges(), change), { label: LABEL, properties: ['since'] });
    await expect(page(pager)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', message });
  });

  it.each(['hash', 'ordinal'] as const)('refuses a label directory, and a presence directory, without its %s root', async (order) => {
    for (const [index, criteria] of [[byLabel, { label: LABEL }], [since, { properties: ['since'] }]] as const) {
      const root = SelectionDirectoryAddress.root({ index, set: 'edge' }, SelectionDirectoryLayout.CURRENT, order).key();
      const fixture = await damaged(await edges(), { dropped: (record) => record.key().equals(root) });
      await expect(page(pagerOf(fixture, criteria))).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
    }
  });

  it('refuses a cursor that the directory does not list', async () => {
    const from = SelectionCursor.past(GraphOrdinal.fromDot('edge', new Dot('zed', 1)), edgeKey('zed'));
    await expect(page(pagerOf(await edges(), { label: LABEL }), { from })).rejects.toMatchObject({
      code: 'E_CONE_RECORD_CORRUPT', message: 'Edge selection cursor names a missing directory chunk',
    });
  });
});
