import { describe, expect, it, vi } from 'vitest';

import type PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionGeometry from '../../../src/domain/retained/SelectionGeometry.ts';
import GraphOrdinal from '../../../src/domain/retained/GraphOrdinal.ts';
import SelectionDirectoryEntry from '../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryBucket from '../../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryBranch from '../../../src/domain/retained/SelectionDirectoryBranch.ts';
import InMemoryConeRecordStore from '../../helpers/InMemoryConeRecordStore.ts';
import { chunkOf, directoryRoots, referenceDirectoryWrites } from '../../helpers/selectionDirectoryFixtures.ts';
import type OrdinalChunk from '../../../src/domain/retained/OrdinalChunk.ts';
import SelectionIndex from '../../../src/domain/retained/SelectionIndex.ts';
import ConeReader from '../../../src/domain/services/cone/ConeReader.ts';
import ConeWriteBasis from '../../../src/domain/services/cone/ConeWriteBasis.ts';
import ConeNodeRecord from '../../../src/domain/services/cone/ConeNodeRecord.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import PropertyClear from '../../../src/domain/types/ops/PropertyClear.ts';
import NodeRemove from '../../../src/domain/types/ops/NodeRemove.ts';
import { WARP_WRITER_LIMIT } from '../../../src/application/WarpWriteComposition.ts';
import HubHistory, { EXISTING_WRITER_WRITES, hubWriter } from '../../performance/selection-cost/HubHistory.ts';
import itemAt from '../../performance/selection-cost/ListItem.ts';
import MarginsHistory from '../../performance/selection-cost/MarginsHistory.ts';
import PatchMint from '../../performance/selection-cost/PatchMint.ts';
import withPreviousVersionLinks from '../../performance/selection-cost/PreviousVersionLinks.ts';
import SeededPicker from '../../performance/selection-cost/SeededPicker.ts';
import { costCategory, measureWorkload } from '../../performance/selection-cost/SelectionCostRunner.ts';
import SelectionWorkload from '../../performance/selection-cost/SelectionWorkload.ts';
import EdgeUpsertHistory, { EDGE_UPSERT_SHARES, edgeUpsertOperation } from '../../performance/selection-cost/EdgeUpsertHistory.ts';
import EdgeRemove from '../../../src/domain/types/ops/EdgeRemove.ts';
import EdgePropSet from '../../../src/domain/types/ops/EdgePropSet.ts';
import PropSet from '../../../src/domain/types/ops/PropSet.ts';
import type { PatchOp } from '../../../src/domain/types/ops/unions.ts';
import type { PropValue } from '../../../src/domain/types/PropValue.ts';
import { LWWRegister } from '../../../src/domain/crdt/LWW.ts';
import ConeEdgeRecord from '../../../src/domain/services/cone/ConeEdgeRecord.ts';
import type { ConeRecord } from '../../../src/domain/services/cone/ConeRecord.ts';
import type ConeRecordKey from '../../../src/domain/services/cone/ConeRecordKey.ts';
import type ConeRecordSnapshot from '../../../src/domain/services/cone/ConeRecordSnapshot.ts';
import ConeRoot from '../../../src/domain/services/cone/ConeRoot.ts';
import { encodeEdgeKey } from '../../../src/domain/services/KeyCodec.ts';
import { lowerCanonicalOp } from '../../../src/domain/services/OpNormalizer.ts';
import { EventId } from '../../../src/domain/utils/EventId.ts';
import { selectionWorkloads } from '../../performance/selection-cost/SelectionWorkloadCatalog.ts';

const byName = (name: string, f1Count = 60): SelectionWorkload => {
  const workload = selectionWorkloads(f1Count).find((candidate) => candidate.name === name);
  if (workload === undefined) {
    throw new RangeError(`no workload ${name}`);
  }
  return workload;
};

/** A clock that never moves: the bytes and pages measure the same, and every latency is 0. */
const still = (): number => 0;

/** The bytes that the link of `last` adds to its write, after `first` set the same register. */
async function linkCost(first: PatchOp, last: PatchOp): Promise<number> {
  const rewrite = new SelectionWorkload({
    name: 'rewrite', role: 'representative', window: 1,
    patches: () => {
      const minted = new PatchMint();
      return [minted.patch('a', [new NodeAdd('x', minted.dot('a'))]), minted.patch('a', [first]), minted.patch('a', [last])];
    },
  });
  const withLink = await measureWorkload(rewrite, still);
  const unlinked = [
    vi.spyOn(ConeWriteBasis.prototype, 'nodePropertyPrevious').mockReturnValue(undefined),
    vi.spyOn(ConeWriteBasis.prototype, 'edgePropertyPrevious').mockReturnValue(undefined),
  ];
  try {
    const withoutLink = await measureWorkload(rewrite, still);
    return withLink.total - withoutLink.total;
  } finally {
    unlinked.forEach((spy) => { spy.mockRestore(); });
  }
}

/** A store that answers for the records written last, whatever root it is asked for, as the ledger's store does. */
class LatestRecordStore extends InMemoryConeRecordStore {
  #root = ConeRoot.empty();

  override async readRecords(_root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    return await super.readRecords(this.#root, keys);
  }

  override async writeRecords(root: ConeRoot, records: readonly ConeRecord[]): Promise<ConeRoot> {
    this.#root = await super.writeRecords(root, records);
    return this.#root;
  }
}

const opsOf =(patches: Iterable<PatchEntry>): string[] => [...patches].flatMap((entry) => entry.patch.ops.map((op) => op.constructor.name));

describe('selection cost workloads (#816 ledger)', () => {
  it('lists the representative workloads and the hub worst case, each windowed', () => {
    expect(selectionWorkloads().map((workload) => [workload.name, workload.role, workload.window])).toEqual([
      ['f1', 'representative', 2_000], ['history-8w', 'representative', 2_000], ['margins', 'representative', 2_000],
      ['edge-upsert', 'representative', 2_000], ['hub-newcomer-legal', 'worst-case', 1], ['hub-first-writer', 'worst-case', 1],
      ['hub-existing-writer', 'worst-case', EXISTING_WRITER_WRITES], ['hub-successive-newcomers', 'worst-case', WARP_WRITER_LIMIT],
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

  it('generates the hub worst case at the writer ceiling and one past it: a hub, the listed writers, then a newcomer that sorts first', () => {
    for (const [name, listed] of [['hub-newcomer-legal', WARP_WRITER_LIMIT - 1], ['hub-first-writer', WARP_WRITER_LIMIT]] as const) {
      const patches = [...byName(name).patches()];
      expect(patches).toHaveLength(listed + 2);
      const last = patches.at(-1)?.patch;
      expect(patches.slice(1, -1).every((entry) => last !== undefined && entry.patch.writer > last.writer)).toBe(true);
      expect(new Set(patches.map((entry) => entry.patch.writer)).size).toBe(listed + 1);
    }
    expect(hubWriter(0) < hubWriter(1) && hubWriter(31) < hubWriter(32)).toBe(true);
    expect(hubWriter(WARP_WRITER_LIMIT)).toMatch(/^w_[0-9a-v]{26}$/);
  });

  it('generates existing writers after the newcomer, and successive newcomers that each sort first', () => {
    const existing = [...new HubHistory().existingWriters(4)];
    expect(existing).toHaveLength(1 + 4 + 1 + EXISTING_WRITER_WRITES);
    expect(new Set(existing.slice(-EXISTING_WRITER_WRITES).map((entry) => entry.patch.writer))).toEqual(new Set([hubWriter(0), hubWriter(4)]));
    expect([...byName('hub-existing-writer').patches()]).toHaveLength(1 + WARP_WRITER_LIMIT + 1 + EXISTING_WRITER_WRITES);
    expect([...byName('hub-successive-newcomers').patches()]).toHaveLength(1 + WARP_WRITER_LIMIT);
    const successive = [...new HubHistory().successiveNewcomers(5)].map((entry) => entry.patch.writer);
    expect(successive).toEqual([5, 4, 3, 2, 1].reduce((ids, index) => [...ids, hubWriter(index)], [hubWriter(6)]));
  });

  it('rewrites the directory records of the reference directories for a newcomer, and none for an existing writer in its blocks (#1292)', async () => {
    const hubChunk = (index: number): OrdinalChunk => chunkOf(hubWriter(index), 1, 'edge');
    const listed = Array.from({ length: 512 }, (_unused, position) => hubChunk(position + 1));
    const newcomer = await measureWorkload(new SelectionWorkload({ name: 'newcomer', role: 'worst-case', window: 1, patches: () => new HubHistory().newcomer(512) }), still);
    // Oracle: each of live edge, in/hub and label/cites moves from the listed chunks to those and the newcomer's; its own out directory is new.
    const joined = 3 * referenceDirectoryWrites(listed, [hubChunk(0), ...listed]) + referenceDirectoryWrites([], [hubChunk(0)]);
    expect(newcomer.directoryPages).toEqual({ mean: joined, max: joined });
    const existing = await measureWorkload(new SelectionWorkload({
      name: 'existing', role: 'worst-case', window: EXISTING_WRITER_WRITES, patches: () => new HubHistory().existingWriters(512),
    }), still);
    // Only the shared out/m directory changes: it starts with the newcomer, then the last listed writer joins it.
    const shared = [referenceDirectoryWrites([], [hubChunk(0)]), referenceDirectoryWrites([hubChunk(0)], [hubChunk(0), hubChunk(512)])];
    expect(existing.directoryPages).toEqual({ mean: (shared[0] ?? 0) / EXISTING_WRITER_WRITES + (shared[1] ?? 0) / EXISTING_WRITER_WRITES, max: Math.max(...shared) });
    const successive = await measureWorkload(new SelectionWorkload({
      name: 'successive', role: 'worst-case', window: 300, patches: () => new HubHistory().successiveNewcomers(300),
    }), still);
    // Newcomer N joins the three hub directories in front of every listed chunk and starts its own out directory.
    const writes: number[] = [];
    let present: OrdinalChunk[] = [];
    for (let index = 300; index >= 1; index -= 1) {
      const next = [hubChunk(index), ...present];
      writes.push(3 * referenceDirectoryWrites(present, next) + referenceDirectoryWrites([], [hubChunk(index)]));
      present = next;
    }
    expect(successive.directoryPages.max).toBe(Math.max(...writes));
    expect(successive.directoryPages.mean).toBeCloseTo(writes.reduce((sum, count) => sum + count, 0) / writes.length, 9);
  });

  it('reports the latency of a write less the time the store spent counting bytes', async () => {
    let now = 0;
    const ticking = (): number => {
      now += 1;
      return now;
    };
    const timed = await measureWorkload(new SelectionWorkload({ name: 'timed', role: 'representative', window: 3, patches: () => byName('f1', 3).patches() }), ticking);
    // One tick to start, two around each store write (counted out), one to end: two ticks remain.
    expect(timed.latencyMs).toEqual({ mean: 2, p99: 2, max: 2 });
    const stillCost = await measureWorkload(new SelectionWorkload({ name: 'timed', role: 'representative', window: 3, patches: () => byName('f1', 3).patches() }), still);
    expect(stillCost.latencyMs).toEqual({ mean: 0, p99: 0, max: 0 });
  });

  it('times one key computation per root write, not the classification that follows it (CodeRabbit 4807013618)', async () => {
    // The clock moves one step for each key a directory root computes, so `hashMs` counts root key computations.
    let keys = 0;
    const key = SelectionDirectoryBucket.prototype.key;
    const spy = vi.spyOn(SelectionDirectoryBucket.prototype, 'key').mockImplementation(function counted(this: SelectionDirectoryBucket) {
      if (this.address.path === '') { keys += 1; }
      return key.call(this);
    });
    const branchKey = SelectionDirectoryBranch.prototype.key;
    const branchSpy = vi.spyOn(SelectionDirectoryBranch.prototype, 'key').mockImplementation(function counted(this: SelectionDirectoryBranch) {
      if (this.address.path === '') { keys += 1; }
      return branchKey.call(this);
    });
    try {
      // Successive newcomers open boundary chunks now and then, so some of the measured writes write a root.
      const successive = await measureWorkload(new SelectionWorkload({
        name: 'successive', role: 'worst-case', window: 300, patches: () => new HubHistory().successiveNewcomers(300),
      }), () => keys);
      expect(successive.roots.written).toBeGreaterThan(0);
      expect(successive.roots.hashMs).toBeCloseTo(successive.roots.written, 9);
    } finally {
      branchSpy.mockRestore();
      spy.mockRestore();
    }
  });

  it('generates the edge-upsert history: a load, then labelled saves with the fixed shares', () => {
    const history = new EdgeUpsertHistory(816, 400);
    const patches = [...history.patches()];
    const ops = opsOf(patches);
    expect(ops.filter((name) => name === NodeAdd.name).length).toBeGreaterThanOrEqual(1_000);
    expect(ops.filter((name) => name === EdgeAdd.name).length).toBeGreaterThanOrEqual(3_000);
    expect(() => [...history.patches()]).toThrow(/once/);
    expect(opsOf(new EdgeUpsertHistory(816, 400).patches())).toEqual(ops);
    const saves = patches.slice(-400);
    const labels = saves.map((entry) => edgeUpsertOperation(entry));
    const counts = new Map<string | null, number>();
    labels.forEach((label) => counts.set(label, (counts.get(label) ?? 0) + 1));
    expect(new Set(counts.keys())).toEqual(new Set(['readd', 'new-edge', 'node-property', 'new-node', 'remove-edge']));
    expect(Math.abs((counts.get('readd') ?? 0) / 400 - EDGE_UPSERT_SHARES.readd)).toBeLessThan(0.08);
    expect(patches.slice(0, -400).every((entry) => edgeUpsertOperation(entry) === null)).toBe(true);
    // A re-add names an edge that is live at that point; a remove observes every add-dot of its edge.
    const live = new Map<string, string[]>();
    for (const entry of patches) {
      for (const op of entry.patch.ops) {
        if (op instanceof EdgeAdd) {
          const key = `${op.from}\0${op.to}\0${op.label}`;
          if (edgeUpsertOperation(entry) === 'readd') {
            expect(live.has(key)).toBe(true);
          }
          live.set(key, [...live.get(key) ?? [], Dot.encode(op.dot)]);
        }
        if (op instanceof EdgeRemove) {
          const key = `${op.from}\0${op.to}\0${op.label}`;
          expect([...op.observedDots]).toEqual(live.get(key));
          live.delete(key);
        }
      }
    }
  });

  it('labels a new-edge draw that lands on a live edge as a re-add', () => {
    // Two nodes and one label leave four possible edges, so new-edge draws soon land on live ones.
    const patches = [...new EdgeUpsertHistory(816, 200, { nodes: 2, edges: 8 }).patches()];
    const live = new Set<string>();
    let landed = 0;
    for (const entry of patches) {
      for (const op of entry.patch.ops) {
        if (op instanceof EdgeAdd) {
          const key = `${op.from}\0${op.to}\0${op.label}`;
          landed += edgeUpsertOperation(entry) === 'readd' && live.has(key) ? 1 : 0;
          expect(edgeUpsertOperation(entry) === 'new-edge' && live.has(key)).toBe(false);
          live.add(key);
        }
        if (op instanceof EdgeRemove) {
          live.delete(`${op.from}\0${op.to}\0${op.label}`);
        }
      }
    }
    expect(landed).toBeGreaterThan(0);
  });

  it('measures the cost of each edge-upsert operation beside the aggregate', async () => {
    const upsert = new SelectionWorkload({
      name: 'upsert', role: 'representative', window: 40, patches: () => new EdgeUpsertHistory(816, 40).patches(), operationOf: edgeUpsertOperation,
    });
    const measured = await measureWorkload(upsert, still);
    expect([...measured.operations.values()].reduce((sum, operation) => sum + operation.writes, 0)).toBe(40);
    expect([...measured.operations.keys()].every((name) => ['readd', 'new-edge', 'node-property', 'new-node', 'remove-edge'].includes(name))).toBe(true);
    expect([...byName('edge-upsert').patches()].length).toBeGreaterThan(2_000);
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

  it('counts the previous-version links of property writes, as a Warp write records them (#1334)', async () => {
    const reader = new ConeReader(new InMemoryConeRecordStore());
    const mint = new PatchMint();
    const added = mint.patch('w1', [new NodeAdd('x', mint.dot('w1'))]);
    expect(await withPreviousVersionLinks(added, reader)).toBe(added);
    const first = mint.patch('w1', [new NodePropSet('x', 'k', 0)]);
    const linked = await withPreviousVersionLinks(first, reader);
    expect(linked.sha).toBe(first.sha);
    expect(linked.patch.ops[0]).toMatchObject({ value: 0, previous: [] });

    // A link to one event holds its commit id (40 bytes), and its other fields and framing stay below 24 bytes.
    const nodeSet = new NodePropSet('x', 'k', 1);
    const edgeSet = new EdgePropSet({ from: 'x', to: 'y', label: 'l', key: 'k', value: 1 });
    for (const [set, last] of [[nodeSet, nodeSet], [nodeSet, new PropertyClear('x', 'k')], [edgeSet, edgeSet], [lowerCanonicalOp(edgeSet), lowerCanonicalOp(edgeSet)]] as const) {
      const cost = await linkCost(set, last);
      expect(cost).toBeGreaterThan(40);
      expect(cost).toBeLessThan(64);
    }
  });

  it('gives each form of a property write the link of its own register (#1665)', async () => {
    const event = (writer: string): EventId => new EventId(1, writer, 'c'.repeat(40), 0);
    const store = new LatestRecordStore();
    const members = { addDots: new Set(['w1:1']), tombstones: new Set<string>(), birth: null };
    const held = (writer: string) => new Map([['k', LWWRegister.set<PropValue>(event(writer), 1)]]);
    await store.writeRecords(ConeRoot.empty(), [
      new ConeNodeRecord({ ...members, nodeId: 'x', clear: null, props: held('node') }),
      new ConeEdgeRecord({ ...members, edgeKey: encodeEdgeKey('x', 'y', 'l'), remove: null, props: held('edge') }),
    ]);
    const edge = { from: 'x', to: 'y', label: 'l' };
    const written = [
      new NodePropSet('x', 'k', 2), new PropSet('x', 'k', 2), new PropertyClear('x', 'k'), new EdgePropSet({ ...edge, key: 'k', value: 2 }),
      lowerCanonicalOp(new EdgePropSet({ ...edge, key: 'k', value: 2 })), new EdgePropSet({ ...edge, key: 'fresh', value: 2 }), new PropSet('x', 'fresh', 2),
    ];
    const linked = await withPreviousVersionLinks(new PatchMint().patch('w1', written), new ConeReader(store));
    const [node, edgeEvent] = [[event('node')], [event('edge')]];
    expect(linked.patch.ops.map((op) => ('previous' in op ? op.previous : null))).toEqual([node, node, node, edgeEvent, edgeEvent, [], []]);
    expect(linked.patch.ops.map(({ type }) => type)).toEqual(written.map(({ type }) => type));
    expect(linked.patch.ops[4]).toMatchObject({ ...written[4] });
  });

  it('measures only the last window of writes, the same bytes on every run', async () => {
    const tail = await measureWorkload(new SelectionWorkload({ name: 'tail', role: 'representative', window: 2, patches: () => byName('f1', 5).patches() }), still);
    const all = await measureWorkload(new SelectionWorkload({ name: 'tail', role: 'representative', window: 5, patches: () => byName('f1', 5).patches() }), still);
    expect(tail.writes).toBe(2);
    expect(tail.total).not.toBe(all.total);
    const first = await measureWorkload(byName('f1', 60), still);
    const second = await measureWorkload(byName('f1', 60), still);
    expect(first.writes).toBe(60);
    expect(first.operations.size).toBe(0);
    expect(first.plane).toBeGreaterThan(0);
    expect(first.nonPlane).toBeGreaterThan(0);
    expect(second.toJSON()).toEqual(first.toJSON());
  });

  it('refuses a workload that writes fewer patches than its window, or that has a malformed name or window', async () => {
    const short = new SelectionWorkload({ name: 'short', role: 'representative', window: 5, patches: () => [...byName('f1', 2).patches()] });
    await expect(measureWorkload(short, still)).rejects.toThrow(/fewer than its window/);
    expect(() => new SelectionWorkload({ name: 'Bad Name', role: 'representative', window: 1, patches: () => [] })).toThrow(RangeError);
    expect(() => new SelectionWorkload({ name: 'ok', role: 'representative', window: 0, patches: () => [] })).toThrow(RangeError);
  });

  it('refuses an obstructed patch', async () => {
    const mint = new PatchMint();
    const obstructed = new SelectionWorkload({
      name: 'obstructed', role: 'representative', window: 1,
      patches: () => [mint.patch('w', [new NodeAdd('n', new Dot('w', 2)), new NodeAdd('m', new Dot('w', 2))]), mint.patch('w', [new NodeRemove('n', ['w:2'])])],
    });
    await expect(measureWorkload(obstructed, still)).rejects.toThrow(/obstructed/);
  });

  it('counts a selection record under its class and index family, and any other record under its family', () => {
    const ordinal = GraphOrdinal.fromDot('edge', new Dot('w', 1));
    expect(costCategory(OrdinalBitmapBlock.emptyOfOrdinal(LIVENESS_INDEX, ordinal, SelectionGeometry.chunks()))).toBe('selection:OrdinalBitmapBlock:live');
    expect(costCategory(OrdinalBitmapBlock.emptyOfOrdinal(SelectionIndex.label('x'), ordinal, SelectionGeometry.chunks()))).toBe('selection:OrdinalBitmapBlock:label');
    const block = OrdinalBitmapBlock.emptyOfOrdinal(SelectionIndex.adjacency('out', 'n'), ordinal, SelectionGeometry.chunks());
    const entries = [new SelectionDirectoryEntry({ chunk: block.chunk, liveBlocks: 1n })];
    const [hash, ordered] = directoryRoots({ index: block.index, set: 'edge' });
    expect(costCategory(new SelectionDirectoryBucket(hash, entries))).toBe('selection:SelectionDirectoryBucket:root:hash');
    expect(costCategory(new SelectionDirectoryBranch(ordered, '', [1, 1, 0, 0]))).toBe('selection:SelectionDirectoryBranch:root:ordinal');
    expect(costCategory(ConeNodeRecord.empty('n'))).toBe('node');
  });
});
