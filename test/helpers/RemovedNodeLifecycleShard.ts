import { Dot, encodeDot } from '../../src/domain/crdt/Dot.ts';
import { INDEX_SHARD_LIMITS } from '../../src/domain/materialization/IndexShardLimits.ts';
import { applyPatchOp, createEmptyState } from '../../src/domain/services/JoinReducer.ts';
import NodeLifecycleIndexBuilder from '../../src/domain/services/index/NodeLifecycleIndexBuilder.ts';
import type WarpState from '../../src/domain/services/state/WarpState.ts';
import WarpStream from '../../src/domain/stream/WarpStream.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../src/domain/types/ops/NodeRemove.ts';
import PropSet from '../../src/domain/types/ops/PropSet.ts';
import { EventId } from '../../src/domain/utils/EventId.ts';
import { IndexShardEncodeTransform } from '../../src/infrastructure/adapters/IndexShardEncodeTransform.ts';
import codec from '../../src/infrastructure/codecs/CborCodec.ts';

const SHA = 'a'.repeat(40);

/**
 * CBOR items of one removed-node record in a lifecycle shard: 15, plus its tombstoned-dot
 * list and the one dot in it, and its empty live-dot list.
 */
export const REMOVED_RECORD_ITEMS = 18;
/** CBOR items of the lifecycle shard envelope around its records. */
export const LIFECYCLE_ENVELOPE_ITEMS = 5;

/**
 * A state of `count` removed nodes whose 40-hex ids all route to the `aa` lifecycle shard:
 * each added, written twice and removed, never added again.
 */
export function removedNodesInOneShard(count: number): WarpState {
  const state = createEmptyState();
  let lamport = 0;
  const next = (): EventId => new EventId(++lamport, 'w', SHA, 0);
  for (let index = 0; index < count; index += 1) {
    const node = `aa${index.toString(16).padStart(38, '0')}`;
    const dot = Dot.create('w', index + 1);
    applyPatchOp(state, new NodeAdd(node, dot), next());
    applyPatchOp(state, new PropSet(node, 'name', 'n'), next());
    applyPatchOp(state, new PropSet(node, 'kind', 'thing'), next());
    applyPatchOp(state, new NodeRemove(node, [encodeDot(dot)]), next());
  }
  return state;
}

/**
 * Encodes the lifecycle family of `state` with `maxItems` in place of the index root's item
 * limit (by default the production one), as the index writer does, and returns each member's
 * byte length. The writer checks the 16 MiB byte limit separately, after encoding.
 */
export async function lifecycleShardSizes(state: WarpState, maxItems: number = INDEX_SHARD_LIMITS.structureLimits.maxItems): Promise<ReadonlyMap<string, number>> {
  const transform = new IndexShardEncodeTransform(codec, {
    maxBytes: INDEX_SHARD_LIMITS.maxBytes,
    structureLimits: { ...INDEX_SHARD_LIMITS.structureLimits, maxItems },
  });
  const sizes = new Map<string, number>();
  for await (const [path, bytes] of WarpStream.from(NodeLifecycleIndexBuilder.fromState(state).yieldShards()).pipe(transform)) {
    sizes.set(path, bytes.length);
  }
  return sizes;
}
