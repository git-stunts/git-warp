import { afterEach, describe, expect, it, vi } from 'vitest';
import { EdgeShard } from '../../../../src/domain/artifacts/EdgeShard.ts';
import type { IndexShard } from '../../../../src/domain/artifacts/IndexShard.ts';
import { MetaShard } from '../../../../src/domain/artifacts/MetaShard.ts';
import { PropertyShard } from '../../../../src/domain/artifacts/PropertyShard.ts';
import { ReceiptShard } from '../../../../src/domain/artifacts/ReceiptShard.ts';
import LogicalBitmapIndexBuilder from '../../../../src/domain/services/index/LogicalBitmapIndexBuilder.ts';
import LogicalIndexBuildService from '../../../../src/domain/services/index/LogicalIndexBuildService.ts';
import PropertyIndexBuilder from '../../../../src/domain/services/index/PropertyIndexBuilder.ts';
import type WarpState from '../../../../src/domain/services/state/WarpState.ts';
import { getRoaringBitmap32 } from '../../../../src/domain/utils/roaring.ts';
import { fixtureToState, makeFixture } from '../../../helpers/fixtureDsl.ts';

/** A 40-digit hex node id, so its first two digits name its shard. */
function nodeIn(shardKey: string): string {
  return shardKey.padEnd(40, '0');
}

const [A, B, C, D] = ['aa', 'bb', 'cc', 'dd'].map(nodeIn) as [string, string, string, string];

/** Four nodes in four shards, a ring of edges under two labels, and one property for two nodes. */
function ringState(): WarpState {
  return fixtureToState(makeFixture({
    nodes: [A, B, C, D],
    edges: [
      { from: A, to: B, label: 'knows' },
      { from: B, to: C, label: 'owns' },
      { from: C, to: D, label: 'knows' },
      { from: D, to: A, label: 'owns' },
    ],
    props: [
      { nodeId: A, key: 'name', value: 'a' },
      { nodeId: C, key: 'name', value: 'c' },
    ],
  }));
}

function nameOf(shard: IndexShard): string {
  const direction = shard instanceof EdgeShard ? `:${shard.direction}` : '';
  return `${shard.constructor.name}${direction}:${shard.shardKey}`;
}

/** Counts the shards that both builders produce, without changing them. */
function countProducedShards(): () => number {
  let produced = 0;
  for (const prototype of [LogicalBitmapIndexBuilder.prototype, PropertyIndexBuilder.prototype]) {
    const original = prototype.yieldShards;
    vi.spyOn(prototype, 'yieldShards').mockImplementation(function* counted(this: never) {
      for (const shard of original.call(this)) {
        produced += 1;
        yield shard as never;
      }
    });
  }
  return () => produced;
}

/** Counts bitmap serializations, the cost of producing a meta or edge shard. */
function countSerializedBitmaps(): () => number {
  const spy = vi.spyOn(getRoaringBitmap32().prototype, 'serialize');
  return () => spy.mock.calls.length;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('LogicalIndexBuildService.buildStream production', () => {
  it('produces no shard and serializes no bitmap before the stream is consumed', () => {
    const produced = countProducedShards();
    const serialized = countSerializedBitmaps();

    const { receipt } = new LogicalIndexBuildService().buildStream(ringState());

    expect(receipt).toMatchObject({ version: 1, nodeCount: 4, labelCount: 2, shardCount: 4 });
    expect(produced()).toBe(0);
    expect(serialized()).toBe(0);
  });

  it('stays at most one shard per builder ahead of the consumer', async () => {
    const produced = countProducedShards();
    const { stream } = new LogicalIndexBuildService().buildStream(ringState());
    let consumed = 0;

    for await (const shard of stream) {
      expect(shard.shardKey).not.toBe('');
      consumed += 1;
      expect(produced()).toBeLessThanOrEqual(consumed + 1);
    }

    expect(consumed).toBe(16);
    expect(produced()).toBe(16);
  });

  it('produces nothing more after the consumer stops early, also on a second read', async () => {
    const produced = countProducedShards();
    const { stream } = new LogicalIndexBuildService().buildStream(ringState());
    let consumed = 0;

    for await (const shard of stream) {
      expect(shard.shardKey).not.toBe('');
      consumed += 1;
      if (consumed === 3) { break; }
    }
    const producedAtStop = produced();

    expect(producedAtStop).toBeLessThanOrEqual(consumed + 1);
    expect(await stream.collect()).toEqual([]);
    expect(produced()).toBe(producedAtStop);
  });

  it('gives a mid-stream source failure to the consumer after the shards before it', async () => {
    const failure = new RangeError('shard production failed');
    const original = LogicalBitmapIndexBuilder.prototype.yieldShards;
    vi.spyOn(LogicalBitmapIndexBuilder.prototype, 'yieldShards').mockImplementation(function* failing(this: LogicalBitmapIndexBuilder) {
      const shards = original.call(this);
      yield shards.next().value;
      yield shards.next().value;
      throw failure;
    });
    const { stream } = new LogicalIndexBuildService().buildStream(ringState());
    const delivered: string[] = [];

    await expect(stream.forEach((shard) => { delivered.push(nameOf(shard)); })).rejects.toBe(failure);

    expect(delivered.filter((name) => name.startsWith('MetaShard'))).toEqual(['MetaShard:aa', 'MetaShard:bb']);
  });

  it('serializes only the bitmaps of the edge shard that the consumer pulls', () => {
    const builder = new LogicalIndexBuildService().buildLogicalIndexBuilder(ringState());
    const serialized = countSerializedBitmaps();
    const perEdgeShard: number[] = [];
    let before = 0;

    for (const shard of builder.yieldShards()) {
      if (shard instanceof EdgeShard) {
        perEdgeShard.push(serialized() - before);
      }
      before = serialized();
    }

    // Each edge shard holds one 'all' bitmap and one label bitmap.
    expect(perEdgeShard).toEqual([2, 2, 2, 2, 2, 2, 2, 2]);
  });
});

describe('LogicalIndexBuildService.buildStream output', () => {
  it('emits the shards of both builders in a stable order', async () => {
    const shards = await new LogicalIndexBuildService().buildStream(ringState()).stream.collect();

    // The order that the stream had when buildStream still collected its shards.
    expect(shards.map(nameOf)).toEqual([
      'MetaShard:aa', 'PropertyShard:aa', 'MetaShard:bb', 'PropertyShard:cc', 'MetaShard:cc', 'MetaShard:dd',
      'LabelShard:global',
      'EdgeShard:fwd:aa', 'EdgeShard:fwd:bb', 'EdgeShard:fwd:cc', 'EdgeShard:fwd:dd',
      'EdgeShard:rev:bb', 'EdgeShard:rev:cc', 'EdgeShard:rev:dd', 'EdgeShard:rev:aa',
      'ReceiptShard:receipt',
    ]);
  });

  it('emits the shards and the receipt that buildShards returns', async () => {
    const service = new LogicalIndexBuildService();
    const { stream, receipt } = service.buildStream(ringState());
    const streamed = await stream.collect();
    const built = service.buildShards(ringState());
    const isProperty = (shard: IndexShard): boolean => shard instanceof PropertyShard;

    expect([...streamed.filter((shard) => !isProperty(shard)), ...streamed.filter(isProperty)]).toEqual(built.shards);
    expect(streamed.filter((shard) => shard instanceof ReceiptShard)).toEqual([receipt]);
    expect(receipt).toEqual(built.receipt);
  });

  it('counts only the shards that it emits when an earlier build left an empty meta shard', async () => {
    const existingMeta = { ee: { nodeToGlobal: [], nextLocalId: 0 } };

    const { stream, receipt } = new LogicalIndexBuildService().buildStream(ringState(), { existingMeta });
    const metaShards = (await stream.collect()).filter((shard) => shard instanceof MetaShard);

    expect(metaShards.map(nameOf)).toEqual(['MetaShard:aa', 'MetaShard:bb', 'MetaShard:cc', 'MetaShard:dd']);
    expect(receipt.shardCount).toBe(metaShards.length);
  });
});
