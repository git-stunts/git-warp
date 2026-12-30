/**
 * Pins what the node lifecycle shard family costs per node, so the point at
 * which its largest shard reaches the checkpoint index shard limits is a
 * number that can be checked rather than extrapolated from a scratch run.
 *
 * Fixed input: 10,000 nodes named `node:000000` onwards, one writer, a
 * 40-hex patch sha, two properties per node. `once`: each node added and
 * written. `removed`: each node added, written and then removed, never added
 * again, which retains a birth and clear but drops its two
 * registers. The logical `meta_XX` shards of the `once` state are measured
 * beside them, because both families share the same 256 shard keys and the
 * same limits (`INDEX_SHARD_LIMITS`).
 */

import { describe, expect, it } from 'vitest';
import type { IndexShard } from '../../../../src/domain/artifacts/IndexShard.ts';
import { Dot, encodeDot } from '../../../../src/domain/crdt/Dot.ts';
import { applyPatchOp, createEmptyState } from '../../../../src/domain/services/JoinReducer.ts';
import LogicalIndexBuildService from '../../../../src/domain/services/index/LogicalIndexBuildService.ts';
import NodeLifecycleIndexBuilder from '../../../../src/domain/services/index/NodeLifecycleIndexBuilder.ts';
import {
  decodeNodeLifecycleShard,
  isNodeLifecycleShardPath,
  NODE_LIFECYCLE_RECEIPT_PATH,
} from '../../../../src/domain/services/index/NodeLifecycleShardReader.ts';
import type WarpState from '../../../../src/domain/services/state/WarpState.ts';
import WarpStream from '../../../../src/domain/stream/WarpStream.ts';
import type CodecValue from '../../../../src/domain/types/codec/CodecValue.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../src/domain/types/ops/NodeRemove.ts';
import PropSet from '../../../../src/domain/types/ops/PropSet.ts';
import { EventId } from '../../../../src/domain/utils/EventId.ts';
import { IndexShardEncodeTransform } from '../../../../src/infrastructure/adapters/IndexShardEncodeTransform.ts';
import codec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import {
  LIFECYCLE_ENVELOPE_ITEMS, REMOVED_RECORD_ITEMS, lifecycleShardSizes, removedNodesInOneShard,
} from '../../../helpers/RemovedNodeLifecycleShard.ts';

const NODES = 10_000;
const SHA = 'a'.repeat(40);
const META_SHARD_PATH = /^meta_[0-9a-f]{2}\.cbor$/u;

type Shape = 'once' | 'removed';

type LargestShard = Readonly<{ bytes: number; nodes: number; items: number }>;

function build(shape: Shape): WarpState {
  const state = createEmptyState();
  let lamport = 0;
  const next = (): EventId => new EventId(++lamport, 'w', SHA, 0);
  for (let index = 0; index < NODES; index += 1) {
    const node = `node:${String(index).padStart(6, '0')}`;
    const dot = Dot.create('w', index + 1);
    applyPatchOp(state, new NodeAdd(node, dot), next());
    applyPatchOp(state, new PropSet(node, 'name', `n${String(index)}`), next());
    applyPatchOp(state, new PropSet(node, 'kind', 'thing'), next());
    if (shape === 'removed') {
      applyPatchOp(state, new NodeRemove(node, [encodeDot(dot)]), next());
    }
  }
  return state;
}

async function encoded(shards: Iterable<IndexShard>): Promise<ReadonlyMap<string, Uint8Array>> {
  const members = new Map<string, Uint8Array>();
  for await (const [path, bytes] of WarpStream.from(shards).pipe(new IndexShardEncodeTransform(codec))) {
    members.set(path, bytes);
  }
  return members;
}

/** Every CBOR data item, counted as the bounded validator counts them: containers, map keys and scalars alike. */
function itemCount(value: object | string | number | boolean | null): number {
  if (Array.isArray(value)) {
    return 1 + value.reduce((total: number, child: object | string | number | boolean | null) => total + itemCount(child), 0);
  }
  if (value !== null && typeof value === 'object') {
    return 1 + Object.values(value).reduce(
      (total: number, child: object | string | number | boolean | null) => total + 1 + itemCount(child),
      0,
    );
  }
  return 1;
}

function largest(
  members: ReadonlyMap<string, Uint8Array>,
  include: (path: string) => boolean,
  nodesIn: (bytes: Uint8Array) => number,
): LargestShard {
  let found: LargestShard = { bytes: 0, nodes: 0, items: 0 };
  for (const [path, bytes] of members) {
    if (include(path) && bytes.length > found.bytes) {
      found = { bytes: bytes.length, nodes: nodesIn(bytes), items: itemCount(codec.decode<object>(bytes)) };
    }
  }
  return found;
}

function lifecycleNodes(bytes: Uint8Array): number {
  return codec.decode<{ entries: readonly object[] }>(bytes).entries.length;
}

function metaNodes(bytes: Uint8Array): number {
  return Object.keys(codec.decode<{ nodeToGlobal: object }>(bytes).nodeToGlobal).length;
}

async function largestLifecycleShard(shape: Shape): Promise<LargestShard> {
  const members = await encoded(NodeLifecycleIndexBuilder.fromState(build(shape)).yieldShards());
  return largest(members, isNodeLifecycleShardPath, lifecycleNodes);
}

describe('node lifecycle shard size at 10,000 nodes', () => {
  // A live record is 26 CBOR items and a removed one 17 (its tombstoned-dot
  // list holds the node's one removed dot), plus 5 for the
  // shard envelope; the largest shard holds 50 of the 10,000 nodes.
  it('pins the largest lifecycle shard when every node is live', async () => {
    await expect(largestLifecycleShard('once')).resolves.toEqual({ bytes: 8_878, nodes: 50, items: 1_305 });
  });

  it('pins the largest lifecycle shard when every node was removed and never added again', async () => {
    await expect(largestLifecycleShard('removed')).resolves.toEqual({ bytes: 6_125, nodes: 50, items: 855 });
  });

  it('pins the largest logical meta shard of the same live graph', async () => {
    const members = await encoded(new LogicalIndexBuildService().buildLogicalIndexBuilder(build('once')).yieldShards());
    expect(largest(members, (path) => META_SHARD_PATH.test(path), metaNodes)).toEqual({ bytes: 1_058, nodes: 50, items: 389 });
  });
});

describe('node lifecycle shard ceiling', () => {
  /*
   * Invariant: a lifecycle shard is admitted up to the item limit and refused one record past
   * it, before it is written. One record fills the injected item limit. At production scale,
   * a shard of 117,646 records leaves 13 items of slack (#1341). The production limit at full scale, the 18,411,322-byte shard,
   * runs in the scale-verification lane (test/scale/IndexShardNodeLifecycleCeiling.scale.test.ts).
   */
  const RECORDS = 1;
  const MAX_ITEMS = LIFECYCLE_ENVELOPE_ITEMS + RECORDS * REMOVED_RECORD_ITEMS;

  it('admits one shard of removed-node records that fills the item limit', async () => {
    const sizes = await lifecycleShardSizes(removedNodesInOneShard(RECORDS), MAX_ITEMS);
    expect([...sizes.keys()]).toEqual(['life_aa.cbor', 'life_receipt.cbor']);
  });

  it('refuses one shard of removed-node records one record past the item limit', async () => {
    await expect(lifecycleShardSizes(removedNodesInOneShard(RECORDS + 1), MAX_ITEMS)).rejects.toMatchObject({
      code: 'E_INDEX_SHARD_MALFORMED',
      context: { reason: 'decoded item count exceeds the configured maximum' },
    });
  });

  // The full-scale witness leaves 13 items of slack under its limit; here the limit is exact,
  // so one item short of the shard refuses it.
  it('refuses the same shard at an item limit one item short of it', async () => {
    await expect(lifecycleShardSizes(removedNodesInOneShard(RECORDS), MAX_ITEMS - 1)).rejects.toMatchObject({
      code: 'E_INDEX_SHARD_MALFORMED',
      context: { reason: 'decoded item count exceeds the configured maximum' },
    });
  });
});

describe('node lifecycle tombstones at 10,000 removed nodes', () => {
  // Oracle: each fixture node `node:N` is added with dot `w:N+1` and that dot
  // is removed, so its entry holds exactly that tombstoned dot.
  function expectedDots(): ReadonlyMap<string, readonly string[]> {
    return new Map(Array.from({ length: NODES }, (_, index) => [
      `node:${String(index).padStart(6, '0')}`, [encodeDot(Dot.create('w', index + 1))],
    ]));
  }

  it('adds one dot for each writer to the receipt of the live graph, however many nodes were removed', async () => {
    const live = await encoded(NodeLifecycleIndexBuilder.fromState(build('once')).yieldShards());
    const removed = await encoded(NodeLifecycleIndexBuilder.fromState(build('removed')).yieldShards());

    const receiptOf = (members: ReadonlyMap<string, Uint8Array>) =>
      codec.decode<{ tombstonedDotLimits: string[] }>(members.get(NODE_LIFECYCLE_RECEIPT_PATH) ?? new Uint8Array());

    expect(receiptOf(live).tombstonedDotLimits).toEqual([]);
    expect(receiptOf(removed)).toEqual({ ...receiptOf(live), tombstonedDotLimits: [`w:${String(NODES)}`] });
  });

  it('lists each removed node dot in that node record and nowhere else', async () => {
    const members = await encoded(NodeLifecycleIndexBuilder.fromState(build('removed')).yieldShards());
    const listed = new Map<string, readonly string[]>();
    for (const [path, bytes] of members) {
      if (isNodeLifecycleShardPath(path)) {
        for (const record of decodeNodeLifecycleShard(codec.decode<CodecValue>(bytes), path).values()) {
          listed.set(record.nodeId, record.tombstonedDots);
        }
      }
    }

    expect(listed.size).toBe(NODES);
    expect(listed).toEqual(expectedDots());
  });
});
