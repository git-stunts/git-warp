/** The canonical form of the hidden edge shards (#1663), what they cost, and what their reader refuses. */
import { describe, expect, it } from 'vitest';
import { HIDDEN_EDGE_LIMIT, HiddenEdgeRecord } from '../../../../src/domain/artifacts/HiddenEdgeRecord.ts';
import { HiddenEdgeShard } from '../../../../src/domain/artifacts/HiddenEdgeShard.ts';
import type { IndexShard } from '../../../../src/domain/artifacts/IndexShard.ts';
import { NodeLifecycleReceipt } from '../../../../src/domain/artifacts/NodeLifecycleReceipt.ts';
import TombstonedDotLimits from '../../../../src/domain/artifacts/TombstonedDotLimits.ts';
import { Dot, encodeDot } from '../../../../src/domain/crdt/Dot.ts';
import { applyPatchOp, createEmptyState } from '../../../../src/domain/services/JoinReducer.ts';
import HiddenEdgeIndexBuilder from '../../../../src/domain/services/index/HiddenEdgeIndexBuilder.ts';
import { decodeHiddenEdgeShard, hiddenEdgeShardPath } from '../../../../src/domain/services/index/HiddenEdgeShardReader.ts';
import NodeLifecycleIndexBuilder from '../../../../src/domain/services/index/NodeLifecycleIndexBuilder.ts';
import { decodeNodeLifecycleReceipt, NODE_LIFECYCLE_RECEIPT_PATH } from '../../../../src/domain/services/index/NodeLifecycleShardReader.ts';
import type WarpState from '../../../../src/domain/services/state/WarpState.ts';
import type CodecValue from '../../../../src/domain/types/codec/CodecValue.ts';
import EdgeAdd from '../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../src/domain/types/ops/NodeRemove.ts';
import { EventId } from '../../../../src/domain/utils/EventId.ts';
import { IndexShardEncodeTransform } from '../../../../src/infrastructure/adapters/IndexShardEncodeTransform.ts';
import codec from '../../../../src/infrastructure/codecs/CborCodec.ts';

const path = hiddenEdgeShardPath('gone');
const malformed = expect.objectContaining({ code: 'E_INDEX_SHARD_MALFORMED' });
const invalid = expect.objectContaining({ code: 'E_INVALID_SHARD' });

function encode(shards: Iterable<IndexShard>): ReadonlyMap<string, Uint8Array> {
  const transform = new IndexShardEncodeTransform(codec);
  return new Map([...shards].map((shard) => transform.encodeShard(shard)));
}

/** `nodes` nodes, each joined to the next. One in ten is removed, and its edges stay. */
function warnPolicyHistory(nodes: number): WarpState {
  const state = createEmptyState();
  const name = (index: number): string => `node:${String(index).padStart(6, '0')}`;
  let lamport = 0;
  const next = (): EventId => new EventId(++lamport, 'w', 'a'.repeat(40), 0);
  for (let index = 0; index < nodes; index += 1) {
    applyPatchOp(state, new NodeAdd(name(index), Dot.create('w', index + 1)), next());
  }
  for (let index = 0; index + 1 < nodes; index += 1) {
    applyPatchOp(state, new EdgeAdd({ from: name(index), to: name(index + 1), label: 'rel', dot: Dot.create('w', nodes + index + 1) }), next());
  }
  for (let index = 5; index < nodes; index += 10) {
    applyPatchOp(state, new NodeRemove(name(index), [encodeDot(Dot.create('w', index + 1))]), next());
  }
  return state;
}

describe('hidden edge shards (#1663)', () => {
  it('round-trips the hidden edges of a state under each absent endpoint', () => {
    const state = createEmptyState();
    const event = new EventId(1, 'w', 'a'.repeat(40), 0);
    applyPatchOp(state, new NodeAdd('n', Dot.create('w', 1)), event);
    [['gone', 'z', 'b'], ['gone', 'n', 'rel'], ['n', 'gone', 'rel'], ['n', 'n', 'self'], ['gone', 'n', 'a']].forEach(([from = '', to = '', label = ''], index) => {
      applyPatchOp(state, new EdgeAdd({ from, to, label, dot: Dot.create('w', index + 2) }), event);
    });
    const encoded = encode(NodeLifecycleIndexBuilder.fromState(state).yieldShards());

    expect(decodeHiddenEdgeShard(codec.decode<CodecValue>(encoded.get(path) ?? new Uint8Array()), path).get('gone')?.edges)
      .toEqual({ out: [['n', 'a'], ['n', 'rel'], ['z', 'b']], in: [['n', 'rel']] });
    const other = hiddenEdgeShardPath('z');
    expect(decodeHiddenEdgeShard(codec.decode<CodecValue>(encoded.get(other) ?? new Uint8Array()), other).get('z')?.edges)
      .toEqual({ out: [], in: [['gone', 'b']] });
    expect(decodeNodeLifecycleReceipt(codec.decode<CodecValue>(encoded.get(NODE_LIFECYCLE_RECEIPT_PATH) ?? new Uint8Array()), [...encoded.keys()]))
      .toMatchObject({ hiddenEdgeShardCount: 2 });
  });

  it('stores a node over the limit as one that does not know its edges', () => {
    const over = (count: number): WarpState => {
      const state = createEmptyState();
      for (let index = 0; index < count; index += 1) {
        applyPatchOp(state, new EdgeAdd({ from: 'gone', to: 'gone', label: String(index), dot: Dot.create('w', index + 1) }), new EventId(1, 'w', 'a'.repeat(40), index));
      }
      return state;
    };
    const stored = (count: number) => HiddenEdgeIndexBuilder.fromState(over(count)).shards[0]?.records[0]?.edges;

    // Each edge joins `gone` to itself, so it counts for both of its ends.
    expect(stored(HIDDEN_EDGE_LIMIT / 2)).toMatchObject({ out: { length: HIDDEN_EDGE_LIMIT / 2 } });
    expect(stored(HIDDEN_EDGE_LIMIT / 2 + 1)).toBeNull();
    expect(stored(HIDDEN_EDGE_LIMIT * 2)).toBeNull();
    const [bytes] = encode(HiddenEdgeIndexBuilder.fromState(over(HIDDEN_EDGE_LIMIT * 2)).shards).values();
    expect(decodeHiddenEdgeShard(codec.decode<CodecValue>(bytes ?? new Uint8Array()), path).get('gone')?.edges).toBeNull();
    expect(bytes?.length).toBeLessThan(64);
  });

  it('tells whether an edge is in the direction and the labels that a read asks for', () => {
    const record = new HiddenEdgeRecord({ nodeId: 'gone', edges: { out: [['n', 'rel']], in: [['m', 'own']] } });

    expect(record.hasEdge({ direction: 'out', labels: [] })).toBe(true);
    expect(record.hasEdge({ direction: 'out', labels: ['rel'] })).toBe(true);
    expect(record.hasEdge({ direction: 'out', labels: ['own'] })).toBe(false);
    expect(record.hasEdge({ direction: 'both', labels: ['own'] })).toBe(true);
    // Seen from the other end, the direction is reversed.
    expect(record.joins('n', { direction: 'in', labels: ['rel'] })).toBe(true);
    expect(record.joins('n', { direction: 'in', labels: ['own'] })).toBe(false);
    expect(record.joins('n', { direction: 'out', labels: [] })).toBe(false);
    expect(record.joins('m', { direction: 'out', labels: [] })).toBe(true);
  });

  it('refuses payloads that are not canonical', () => {
    const shard = (edges: CodecValue, node: CodecValue = 'gone'): CodecValue => ({ schemaVersion: 4, entries: [[node, edges]] });
    const good: CodecValue = [[['n', 'rel']], []];
    expect(decodeHiddenEdgeShard(shard(good), path).size).toBe(1);

    for (const bad of [
      null, { schemaVersion: 4 }, { schemaVersion: 3, entries: [] }, { schemaVersion: 4, entries: [], more: 1 },
      shard(undefined), shard([]), shard([[], []]), shard([[['n']], []]), shard([[['n', 1]], []]), shard([[['n', 'b'], ['n', 'a']], []]),
      shard([[['n', 'a'], ['n', 'a']], []]), shard([[['n\0', 'a']], []]), shard(good, 'elsewhere'), shard(good, 1),
      { schemaVersion: 4, entries: [['gone', good], ['gone', good]] },
    ] as const) {
      expect(() => decodeHiddenEdgeShard(bad, path)).toThrow(malformed);
    }
    const many = Array.from({ length: HIDDEN_EDGE_LIMIT + 1 }, (_, index): [string, string] => [String(index).padStart(5, '0'), 'rel']);
    expect(() => decodeHiddenEdgeShard(shard([many, []]), path)).toThrow(malformed);
  });

  it('refuses shard records that are not unique and ascending', () => {
    const record = (nodeId: string) => new HiddenEdgeRecord({ nodeId, edges: null });
    expect(new HiddenEdgeShard({ shardKey: 'aa', records: [record('a'), record('b')] }).records).toHaveLength(2);
    expect(() => new HiddenEdgeShard({ shardKey: 'aa', records: [record('b'), record('a')] })).toThrow(invalid);
    expect(() => new HiddenEdgeShard({ shardKey: 'aa', records: [record('a'), record('a')] })).toThrow(invalid);
    expect(() => Reflect.construct(HiddenEdgeShard, [{ shardKey: 'aa', records: [{ nodeId: 'a', edges: null }] }])).toThrow(invalid);
  });

  it('refuses a receipt whose hidden edge count is not a count', () => {
    const receipt = { schemaVersion: 4, nodeCount: 0, shardCount: 0, floatingTombstones: [], tombstonedDotLimits: [] };
    const current = { ...receipt, hiddenEdgeShardCount: 0, hiddenEdgeLimit: 1024 };
    // The two older forms: no count, and a count without the limit.
    for (const older of [receipt, { ...receipt, hiddenEdgeShardCount: 1 }]) {
      expect(decodeNodeLifecycleReceipt(older, [path])).toMatchObject({ hiddenEdgeShardCount: null, hiddenEdgeLimit: null });
    }
    expect(decodeNodeLifecycleReceipt(current, [])).toMatchObject({ hiddenEdgeShardCount: 0, hiddenEdgeLimit: 1024 });
    for (const bad of [undefined, null, -1, '0']) {
      expect(() => decodeNodeLifecycleReceipt({ ...current, hiddenEdgeShardCount: bad }, [])).toThrow(malformed);
      expect(() => decodeNodeLifecycleReceipt({ ...current, hiddenEdgeLimit: bad }, [])).toThrow(malformed);
    }
    expect(() => decodeNodeLifecycleReceipt({ ...receipt, hiddenEdgeLimit: 1024 }, [])).toThrow(malformed);
    expect(() => decodeNodeLifecycleReceipt({ ...current, hiddenEdgeShardCount: 1 }, [])).toThrow(malformed);
    expect(() => decodeNodeLifecycleReceipt(current, [path])).toThrow(malformed);
  });

  it('writes no receipt that does not know its hidden edges, and builds none that gives the count or the limit alone', () => {
    const receipt = (hiddenEdgeShardCount: number | null, hiddenEdgeLimit: number | null) => new NodeLifecycleReceipt({
      nodeCount: 0, shardCount: 0, floatingTombstones: [], tombstonedDotLimits: TombstonedDotLimits.of([]), hiddenEdgeShardCount, hiddenEdgeLimit,
    });
    expect(() => encode([receipt(null, null)])).toThrow(expect.objectContaining({ code: 'E_INDEX_SHARD_SCHEMA' }));
    expect(() => receipt(0, null)).toThrow(invalid);
    expect(() => receipt(null, 1024)).toThrow(invalid);
  });

  it('lists the edges of a node over the limit under their live ends, and leaves an ordinary graph as it was', () => {
    const state = warnPolicyHistory(4);
    const event = new EventId(99, 'w', 'a'.repeat(40), 0);
    [['hub', 'node:000000', 'x'], ['node:000001', 'hub', 'y'], ['hub', 'gone', 'z'], ['node:000001', 'gone', 'y']].forEach(([from = '', to = '', label = ''], index) => {
      applyPatchOp(state, new EdgeAdd({ from, to, label, dot: Dot.create('w', index + 50) }), event);
    });
    const recordsUnder = (limit: number) => Object.fromEntries(HiddenEdgeIndexBuilder.fromState(state, limit).shards
      .flatMap(({ records }) => records.map(({ nodeId, edges }) => [nodeId, edges])));
    const gone = { out: [], in: [['hub', 'z'], ['node:000001', 'y']] };

    expect(recordsUnder(3)).toEqual({ gone, hub: { out: [['gone', 'z'], ['node:000000', 'x']], in: [['node:000001', 'y']] } });
    expect(recordsUnder(2)).toEqual({
      gone, hub: null, 'node:000000': { out: [], in: [['hub', 'x']] }, 'node:000001': { out: [['hub', 'y']], in: [] },
    });
  });

  it.each([[1_100, 34_547, 733], [10_000, 257_303, 2_685], [100_000, 2_507_561, 22_739]])('pins the cost of a hub with %i hidden edges, and what one read loads', { timeout: 60_000 }, (count, total, read) => {
    const state = createEmptyState();
    for (let index = 0; index < count; index += 1) {
      const node = `node:${String(index).padStart(6, '0')}`;
      applyPatchOp(state, new NodeAdd(node, Dot.create('w', index + 1)), new EventId(1, 'w', 'a'.repeat(40), index));
      applyPatchOp(state, new EdgeAdd({ from: node, to: 'hub', label: 'rel', dot: Dot.create('w', count + index + 1) }), new EventId(1, 'w', 'a'.repeat(40), count + index));
    }
    const sizes = [...encode(HiddenEdgeIndexBuilder.fromState(state).shards).values()].map((bytes) => bytes.length);
    const receipt = encode(NodeLifecycleIndexBuilder.fromState(state).yieldShards()).get(NODE_LIFECYCLE_RECEIPT_PATH)?.length ?? 0;
    // A read loads the receipt, the shard of the hub and the shard of the node that is read.
    const [first = 0, second = 0] = sizes.sort((left, right) => right - left);
    expect({ total: sizes.reduce((sum, size) => sum + size, receipt), read: receipt + first + second }).toEqual({ total, read });
  });

  it('pins what the hidden edges add to a checkpoint of 10,000 nodes', () => {
    const hidden = encode(HiddenEdgeIndexBuilder.fromState(warnPolicyHistory(10_000)).shards);
    const all = encode(NodeLifecycleIndexBuilder.fromState(warnPolicyHistory(10_000)).yieldShards());
    const bytesOf = (members: ReadonlyMap<string, Uint8Array>) => [...members.values()].reduce((sum, bytes) => sum + bytes.length, 0);
    // 1,000 removed nodes leave 2,000 edges: 28.5 bytes for each edge.
    expect({ hidden: bytesOf(hidden), lifecycle: bytesOf(all) }).toEqual({ hidden: 56_912, lifecycle: 860_832 });
  });
});
