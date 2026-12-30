import { describe, expect, it } from 'vitest';
import { Dot, encodeDot } from '../../../../src/domain/crdt/Dot.ts';
import { MetaShard } from '../../../../src/domain/artifacts/MetaShard.ts';
import { applyPatchOp } from '../../../../src/domain/services/JoinReducer.ts';
import { verifyIndex, type VerifyResult } from '../../../../src/domain/services/MaterializedViewVerifier.ts';
import LogicalIndexBuildService from '../../../../src/domain/services/index/LogicalIndexBuildService.ts';
import LogicalIndexReader, { type LogicalIndex } from '../../../../src/domain/services/index/LogicalIndexReader.ts';
import type WarpState from '../../../../src/domain/services/state/WarpState.ts';
import NodeRemove from '../../../../src/domain/types/ops/NodeRemove.ts';
import { EventId } from '../../../../src/domain/utils/EventId.ts';
import { fixtureToState, makeFixture } from '../../../helpers/fixtureDsl.ts';
import SequenceRandomPort from '../../../helpers/SequenceRandomPort.ts';

const NODES = ['A', 'B', 'C', 'D'];

/** NODES plus `extraNodes`, all isolated except for one edge from A to B. */
function stateWith(options: { extraNodes?: string[]; label?: string } = {}): WarpState {
  return fixtureToState(makeFixture({
    nodes: [...NODES, ...(options.extraNodes ?? [])],
    edges: [{ from: 'A', to: 'B', label: options.label ?? 'knows' }],
  }));
}

function indexOf(state: WarpState, existing: WarpState = state): LogicalIndex {
  const service = new LogicalIndexBuildService();
  const seed = service.buildLogicalIndexBuilder(existing);
  const existingMeta = Object.fromEntries([...seed.yieldShards()].flatMap((shard) => (
    shard instanceof MetaShard
      ? [[shard.shardKey, { nodeToGlobal: Object.fromEntries(shard.nodeToGlobal), nextLocalId: shard.nextLocalId }]]
      : []
  )));
  return new LogicalIndexReader().loadFromShards(service.buildShards(state, { existingMeta }).shards).toLogicalIndex();
}

function verify(state: WarpState, logicalIndex: LogicalIndex, options: { sampleRate: number; seed?: number }): VerifyResult {
  return verifyIndex({ state, logicalIndex, random: new SequenceRandomPort(), options: { seed: 7, ...options } });
}

function extra(nodeId: string): VerifyResult['errors'][number] {
  return { nodeId, direction: 'alive', expected: ['false'], actual: ['true'] };
}

describe('verifyIndex at full coverage', () => {
  it('reports one isolated extra live node with its id', () => {
    const result = verify(stateWith(), indexOf(stateWith({ extraNodes: ['GHOST'] })), { sampleRate: 1 });

    expect(result).toEqual({ passed: 8, failed: 1, errors: [extra('GHOST')], seed: 7 });
  });

  it('counts a rate above 1 as full coverage', () => {
    const ghost = indexOf(stateWith({ extraNodes: ['GHOST'] }));

    expect(verify(stateWith(), ghost, { sampleRate: 2 }).errors).toEqual([extra('GHOST')]);
  });

  it('reports every extra live node in ascending id order', () => {
    const index = indexOf(stateWith({ extraNodes: ['Z2', 'E', 'Z1'] }));

    expect(verify(stateWith(), index, { sampleRate: 1 }).errors).toEqual([extra('E'), extra('Z1'), extra('Z2')]);
  });

  it('reports a node that the state removed and the index still holds alive', () => {
    const state = stateWith({ extraNodes: ['GONE'] });
    const stale = indexOf(state);
    // The fixture adds nodes in order from counter 1, so GONE holds dot w1:5.
    applyPatchOp(state, new NodeRemove('GONE', [encodeDot(Dot.create('w1', 5))]), new EventId(99, 'w1', 'b'.repeat(40), 0));
    expect(state.nodeAlive.contains('GONE')).toBe(false);

    expect(verify(state, stale, { sampleRate: 1 }).errors).toEqual([extra('GONE')]);
  });

  it('passes a clean index that keeps the id of a node that is not alive', () => {
    const index = indexOf(stateWith(), stateWith({ extraNodes: ['GONE'] }));
    expect(index.getGlobalId('GONE')).toBeDefined();

    expect(verify(stateWith(), index, { sampleRate: 1 })).toEqual({ passed: 8, failed: 0, errors: [], seed: 7 });
  });

  it('keeps a missing live node distinct from an extra one', () => {
    const state = stateWith({ extraNodes: ['LOST'] });
    const index = indexOf(stateWith({ extraNodes: ['GHOST'] }));

    expect(verify(state, index, { sampleRate: 1 }).errors).toEqual([
      { nodeId: 'LOST', direction: 'alive', expected: ['true'], actual: ['false'] },
      extra('GHOST'),
    ]);
  });

  it('still reports a wrong edge label at both ends', () => {
    const result = verify(stateWith(), indexOf(stateWith({ label: 'owns' })), { sampleRate: 1 });

    expect(result.errors.map(({ nodeId, direction }) => [nodeId, direction])).toEqual([['A', 'out'], ['B', 'in']]);
  });

  it('reports the live nodes of an index over an empty state', () => {
    const empty = fixtureToState(makeFixture({ nodes: [], edges: [] }));

    expect(verify(empty, indexOf(stateWith()), { sampleRate: 1 }).errors).toEqual(NODES.map(extra));
  });
});

describe('verifyIndex at sampled coverage', () => {
  it.each([0.5, 0.99])('does not report an extra live node at rate %d, because it samples the state only', (sampleRate) => {
    const ghost = indexOf(stateWith({ extraNodes: ['GHOST'] }));

    const sampled = verify(stateWith(), ghost, { sampleRate });

    expect(sampled.failed).toBe(0);
    expect(sampled.passed).toBeGreaterThan(0);
    expect(sampled).toEqual(verify(stateWith(), indexOf(stateWith()), { sampleRate }));
  });

  it('selects the same nodes for the same seed', () => {
    const nothing = indexOf(fixtureToState(makeFixture({ nodes: [], edges: [] })));
    const sampledIds = (seed: number): string[] => (
      verify(stateWith(), nothing, { sampleRate: 0.5, seed }).errors.map(({ nodeId }) => nodeId)
    );

    expect(sampledIds(11)).toEqual(sampledIds(11));
    expect(new Set([1, 2, 3, 4, 5, 6, 7, 8].map((seed) => sampledIds(seed).join())).size).toBeGreaterThan(1);
  });
});
