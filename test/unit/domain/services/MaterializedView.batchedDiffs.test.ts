/**
 * The incremental index agrees with a full rebuild after one materialize that
 * applies many patches (#1199).
 *
 * `reducePatches(..., { trackDiff: true })` joins the diff of each patch with
 * `mergeDiffs`. One patch can record two transitions of one element, so the
 * join must count transitions instead of cancelling an add against any remove.
 *
 * Oracle: a full build (`MaterializedViewService.build`) over the base patches
 * and the batch. Each regression case also states the expected value literally.
 * The generated differential uses a fixed seed list, so a failure replays.
 */
import { describe, it, expect } from 'vitest';
import { applyWithDiff, reducePatches } from '../../../../src/domain/services/JoinReducer.ts';
import { Dot, encodeDot } from '../../../../src/domain/crdt/Dot.ts';
import VersionVector from '../../../../src/domain/crdt/VersionVector.ts';
import { decodeEdgeKey } from '../../../../src/domain/services/KeyCodec.ts';
import MaterializedViewService, { type BuildResult } from '../../../../src/domain/services/MaterializedViewService.ts';
import BitmapNeighborProvider from '../../../../src/domain/services/index/BitmapNeighborProvider.ts';
import MockIndexStorage from '../../../helpers/MockIndexStorage.ts';
import { createRng } from '../../../helpers/seededRng.ts';
import type { PatchLike } from '../../../../src/domain/services/JoinReducer.ts';
import type WarpState from '../../../../src/domain/services/state/WarpState.ts';

type Entry = { readonly patch: PatchLike; readonly sha: string };
type Op = PatchLike['ops'][number];

const NODE_IDS = ['a', 'b', 'c'];
const LABELS = ['x', 'y'];
const SEEDS = Array.from({ length: 200 }, (_, index) => index + 1);
const BASE_PATCHES = 2;
const MAX_BATCH_PATCHES = 4;
const MAX_OPS_PER_PATCH = 4;

function entry(lamport: number, ops: PatchLike['ops']): Entry {
  return {
    sha: `a${String(lamport)}`.padEnd(40, '0'),
    patch: { writer: 'A', lamport, ops, context: VersionVector.empty() },
  };
}

function service(): MaterializedViewService {
  return new MaterializedViewService({ indexStore: new MockIndexStorage() });
}

function fullBuild(entries: readonly Entry[]): BuildResult {
  return service().build(reducePatches([...entries]));
}

/** Builds the base tree, then applies the whole batch as one joined diff. */
function incrementalBatch(base: readonly Entry[], batch: readonly Entry[]): BuildResult {
  const views = service();
  const baseResult = views.build(reducePatches([...base]));
  const { state, diff } = reducePatches([...batch], reducePatches([...base]), { trackDiff: true });
  return views.applyDiff({ existingTree: baseResult.tree, diff, state });
}

async function outgoing(result: BuildResult, nodeId: string): Promise<string[]> {
  const edges = await new BitmapNeighborProvider({ logicalIndex: result.logicalIndex }).getNeighbors(nodeId, 'out');
  return edges.map((edge) => `${edge.label}:${edge.neighborId}`).sort();
}

const NODES_A_AND_B = entry(1, [
  { type: 'NodeAdd', node: 'a', dot: Dot.create('A', 1) },
  { type: 'NodeAdd', node: 'b', dot: Dot.create('A', 2) },
]);

describe('incremental index after a multi-patch materialize', () => {
  it('keeps a node dead that one patch removes, then another adds and removes', () => {
    const base = [entry(1, [{ type: 'NodeAdd', node: 'a', dot: Dot.create('A', 1) }])];
    const batch = [
      entry(2, [{ type: 'NodeRemove', node: 'a', observedDots: [encodeDot(Dot.create('A', 1))] }]),
      entry(3, [
        { type: 'NodeAdd', node: 'a', dot: Dot.create('A', 2) },
        { type: 'NodeRemove', node: 'a', observedDots: [encodeDot(Dot.create('A', 2))] },
      ]),
    ];

    const full = fullBuild([...base, ...batch]).logicalIndex.isAlive('a');
    const incremental = incrementalBatch(base, batch).logicalIndex.isAlive('a');

    expect(full).toBe(false);
    expect(incremental).toBe(false);
  });

  it('keeps an edge unindexed that one patch removes, then another adds and removes', async () => {
    const base = [
      NODES_A_AND_B,
      entry(2, [{ type: 'EdgeAdd', from: 'a', to: 'b', label: 'x', dot: Dot.create('A', 3) }]),
    ];
    const batch = [
      entry(3, [{ type: 'EdgeRemove', from: 'a', to: 'b', label: 'x', observedDots: [encodeDot(Dot.create('A', 3))] }]),
      entry(4, [
        { type: 'EdgeAdd', from: 'a', to: 'b', label: 'x', dot: Dot.create('A', 4) },
        { type: 'EdgeRemove', from: 'a', to: 'b', label: 'x', observedDots: [encodeDot(Dot.create('A', 4))] },
      ]),
    ];

    const full = await outgoing(fullBuild([...base, ...batch]), 'a');
    const incremental = await outgoing(incrementalBatch(base, batch), 'a');

    expect(full).toEqual([]);
    expect(incremental).toEqual([]);
  });

  it('keeps a node alive that one patch adds and removes, then another adds again', () => {
    const base = [NODES_A_AND_B];
    const batch = [
      entry(2, [
        { type: 'NodeAdd', node: 'c', dot: Dot.create('A', 3) },
        { type: 'NodeRemove', node: 'c', observedDots: [encodeDot(Dot.create('A', 3))] },
      ]),
      entry(3, [{ type: 'NodeAdd', node: 'c', dot: Dot.create('A', 4) }]),
    ];

    const full = fullBuild([...base, ...batch]).logicalIndex.isAlive('c');
    const incremental = incrementalBatch(base, batch).logicalIndex.isAlive('c');

    expect(full).toBe(true);
    expect(incremental).toBe(true);
  });
});

/** The ops of one generated patch, drawn against the state before the batch patch. */
function generateOps(next: () => number, history: readonly Entry[], dots: { value: number }): Op[] {
  const view = reducePatches([...history]);
  const ops: Op[] = [];
  const count = 1 + Math.floor(next() * MAX_OPS_PER_PATCH);
  for (let index = 0; index < count; index += 1) {
    const op = generateOp(next, view, dots);
    ops.push(op);
    applyWithDiff(view, { writer: 'A', lamport: 1, ops: [op], context: VersionVector.empty() }, 'f'.repeat(40));
  }
  return ops;
}

function pick<T>(next: () => number, values: readonly T[]): T {
  const value = values[Math.floor(next() * values.length)];
  if (value === undefined) {
    throw new Error('pick requires a non-empty list');
  }
  return value;
}

function generateOp(next: () => number, view: WarpState, dots: { value: number }): Op {
  const roll = next();
  const alive = view.nodeAlive.elements();
  const edges = view.edgeAlive.elements();
  if (roll < 0.3 && alive.length > 0) {
    const node = pick(next, alive);
    return { type: 'NodeRemove', node, observedDots: [...view.nodeAlive.getDots(node)] };
  }
  if (roll < 0.45 && edges.length > 0) {
    const key = pick(next, edges);
    return { type: 'EdgeRemove', ...decodeEdgeKey(key), observedDots: [...view.edgeAlive.getDots(key)] };
  }
  dots.value += 1;
  if (roll < 0.75) {
    return { type: 'NodeAdd', node: pick(next, NODE_IDS), dot: Dot.create('A', dots.value) };
  }
  return { type: 'EdgeAdd', from: pick(next, NODE_IDS), to: pick(next, NODE_IDS), label: pick(next, LABELS), dot: Dot.create('A', dots.value) };
}

async function describeIndex(result: BuildResult): Promise<string[]> {
  const rows: string[] = [];
  for (const nodeId of NODE_IDS) {
    rows.push(`${nodeId} alive=${String(result.logicalIndex.isAlive(nodeId))} out=${(await outgoing(result, nodeId)).join(',')}`);
  }
  return rows;
}

describe('generated multi-patch batches', () => {
  it.each(SEEDS)('seed %i: the incremental index equals a full rebuild', async (seed) => {
    const next = createRng(seed).next;
    const dots = { value: 0 };
    const history: Entry[] = [];
    for (let lamport = 1; lamport <= BASE_PATCHES; lamport += 1) {
      history.push(entry(lamport, generateOps(next, history, dots)));
    }
    const base = [...history];
    const batchSize = 2 + Math.floor(next() * (MAX_BATCH_PATCHES - 1));
    for (let index = 0; index < batchSize; index += 1) {
      history.push(entry(history.length + 1, generateOps(next, history, dots)));
    }
    const batch = history.slice(base.length);

    const full = await describeIndex(fullBuild(history));
    const incremental = await describeIndex(incrementalBatch(base, batch));

    expect(incremental).toEqual(full);
  });
});
