import { describe, expect, it } from 'vitest';

import type PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionGeometry from '../../../src/domain/retained/SelectionGeometry.ts';
import GraphOrdinal from '../../../src/domain/retained/GraphOrdinal.ts';
import SelectionDirectoryEntry from '../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryPage from '../../../src/domain/retained/SelectionDirectoryPage.ts';
import SelectionIndex from '../../../src/domain/retained/SelectionIndex.ts';
import ConeNodeRecord from '../../../src/domain/services/cone/ConeNodeRecord.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../src/domain/types/ops/NodeRemove.ts';
import itemAt from '../../performance/selection-cost/ListItem.ts';
import MarginsHistory from '../../performance/selection-cost/MarginsHistory.ts';
import PatchMint from '../../performance/selection-cost/PatchMint.ts';
import SeededPicker from '../../performance/selection-cost/SeededPicker.ts';
import { costCategory, measureWorkload } from '../../performance/selection-cost/SelectionCostRunner.ts';
import SelectionWorkload from '../../performance/selection-cost/SelectionWorkload.ts';
import { selectionWorkloads } from '../../performance/selection-cost/SelectionWorkloadCatalog.ts';

const byName = (name: string, f1Count = 60): SelectionWorkload => {
  const workload = selectionWorkloads(f1Count).find((candidate) => candidate.name === name);
  if (workload === undefined) {
    throw new RangeError(`no workload ${name}`);
  }
  return workload;
};

const opsOf = (patches: Iterable<PatchEntry>): string[] => [...patches].flatMap((entry) => entry.patch.ops.map((op) => op.constructor.name));

describe('selection cost workloads (#816 ledger)', () => {
  it('lists the representative workloads and the hub worst case, each windowed', () => {
    expect(selectionWorkloads().map((workload) => [workload.name, workload.role, workload.window])).toEqual([
      ['f1', 'representative', 2_000], ['history-8w', 'representative', 2_000], ['margins', 'representative', 2_000], ['hub-first-writer', 'worst-case', 1],
    ]);
    expect(byName('f1', 60).window).toBe(60);
  });

  it('mints per-writer dots and Lamport ticks, and a new commit id per patch', () => {
    const mint = new PatchMint();
    expect([mint.dot('a'), mint.dot('a'), mint.dot('b')].map((dot) => Dot.encode(dot))).toEqual([Dot.encode(new Dot('a', 1)), Dot.encode(new Dot('a', 2)), Dot.encode(new Dot('b', 1))]);
    const first = mint.patch('a', []);
    const second = mint.patch('a', []);
    const other = mint.patch('b', []);
    expect([first.patch.lamport, second.patch.lamport, other.patch.lamport]).toEqual([1, 2, 1]);
    expect(new Set([first.sha, second.sha, other.sha]).size).toBe(3);
  });

  it('generates the F1 shape: node adds, edges to earlier nodes, two properties, and a remove every 20th patch', () => {
    const ops = opsOf(byName('f1', 40).patches());
    expect(ops.filter((name) => name === NodeAdd.name)).toHaveLength(40);
    expect(ops.filter((name) => name === NodePropSet.name)).toHaveLength(80);
    expect(ops.filter((name) => name === NodeRemove.name)).toHaveLength(2);
    expect(ops.filter((name) => name === EdgeAdd.name).length).toBeGreaterThan(0);
    expect(opsOf(byName('f1', 40).patches())).toEqual(ops);
  });

  it('generates the margins shape once per history, and refuses a second pass', () => {
    const history = new MarginsHistory(816, 10);
    const ops = opsOf(history.patches());
    expect(ops.filter((name) => name === EdgeAdd.name).length).toBeGreaterThanOrEqual(2_000 + 4_000);
    expect(() => [...history.patches()]).toThrow(/once/);
    expect(opsOf(new MarginsHistory(816, 10).patches())).toEqual(ops);
  });

  it('generates the hub worst case: one hub, 4,096 incoming writers, then a new writer that sorts first', () => {
    const patches = [...byName('hub-first-writer').patches()];
    expect(patches).toHaveLength(4_098);
    const last = patches.at(-1)?.patch;
    expect(patches.slice(1, -1).every((entry) => last !== undefined && entry.patch.writer > last.writer)).toBe(true);
  });

  it('generates the 8-writer history and the margins history through the catalog', () => {
    expect([...byName('history-8w').patches()]).toHaveLength(2_000);
    expect(new Set([...byName('history-8w').patches()].map((entry) => entry.patch.writer)).size).toBe(8);
    const margins = [...byName('margins').patches()];
    expect(margins.slice(-2_000).every((entry) => entry.patch.ops.length <= 7)).toBe(true);
  });

  it('picks seeded items, and refuses a position a list does not have', () => {
    const picker = new SeededPicker(816);
    expect(['a', 'b', 'c']).toContain(picker.pick(['a', 'b', 'c']));
    expect(() => picker.pick([])).toThrow(/No item at 0 of 0/);
    expect(itemAt(['x'], 0)).toBe('x');
    expect(() => itemAt(['x'], 1)).toThrow(RangeError);
  });

  it('measures only the last window of writes, the same bytes on every run', async () => {
    const tail = await measureWorkload(new SelectionWorkload({ name: 'tail', role: 'representative', window: 2, patches: () => byName('f1', 5).patches() }));
    const all = await measureWorkload(new SelectionWorkload({ name: 'tail', role: 'representative', window: 5, patches: () => byName('f1', 5).patches() }));
    expect(tail.writes).toBe(2);
    expect(tail.total).not.toBe(all.total);
    const first = await measureWorkload(byName('f1', 60));
    const second = await measureWorkload(byName('f1', 60));
    expect(first.writes).toBe(60);
    expect(first.plane).toBeGreaterThan(0);
    expect(first.nonPlane).toBeGreaterThan(0);
    expect(second.toJSON()).toEqual(first.toJSON());
  });

  it('refuses a workload that writes fewer patches than its window, or that has a malformed name or window', async () => {
    const short = new SelectionWorkload({ name: 'short', role: 'representative', window: 5, patches: () => [...byName('f1', 2).patches()] });
    await expect(measureWorkload(short)).rejects.toThrow(/fewer than its window/);
    expect(() => new SelectionWorkload({ name: 'Bad Name', role: 'representative', window: 1, patches: () => [] })).toThrow(RangeError);
    expect(() => new SelectionWorkload({ name: 'ok', role: 'representative', window: 0, patches: () => [] })).toThrow(RangeError);
  });

  it('refuses an obstructed patch', async () => {
    const mint = new PatchMint();
    const obstructed = new SelectionWorkload({
      name: 'obstructed', role: 'representative', window: 1,
      patches: () => [mint.patch('w', [new NodeAdd('n', new Dot('w', 2)), new NodeAdd('m', new Dot('w', 2))]), mint.patch('w', [new NodeRemove('n', ['w:2'])])],
    });
    await expect(measureWorkload(obstructed)).rejects.toThrow(/obstructed/);
  });

  it('counts a selection record under its class and index family, and any other record under its family', () => {
    const ordinal = GraphOrdinal.fromDot('edge', new Dot('w', 1));
    expect(costCategory(OrdinalBitmapBlock.emptyOfOrdinal(LIVENESS_INDEX, ordinal, SelectionGeometry.chunks()))).toBe('selection:OrdinalBitmapBlock:live');
    expect(costCategory(OrdinalBitmapBlock.emptyOfOrdinal(SelectionIndex.label('x'), ordinal, SelectionGeometry.chunks()))).toBe('selection:OrdinalBitmapBlock:label');
    const block = OrdinalBitmapBlock.emptyOfOrdinal(SelectionIndex.adjacency('out', 'n'), ordinal, SelectionGeometry.chunks());
    const page = new SelectionDirectoryPage({ index: block.index, set: 'edge', pageIndex: 0, entries: [new SelectionDirectoryEntry({ chunk: block.chunk, liveBlocks: 1n })] });
    expect(costCategory(page)).toBe('selection:SelectionDirectoryPage:out');
    expect(costCategory(ConeNodeRecord.empty('n'))).toBe('node');
  });
});
