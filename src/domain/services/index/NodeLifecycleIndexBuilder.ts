/**
 * Builds the node lifecycle shard family of a checkpoint index root.
 *
 * One `life_XX.cbor` shard per index shard key holds a NodeLifecycleRecord
 * for every live node, and for every other node with a lifecycle record, a
 * register that is not stale, or a tombstoned dot that its entry holds. One `life_receipt.cbor` marks the root
 * as carrying the family, lists the node tombstones that no entry holds, and
 * gives the highest counter of each writer among the ones that an entry holds.
 * Every tombstoned dot is thus listed once, with the node that holds it or,
 * when no node does, in the receipt. The family also holds the hidden edge
 * shards, which HiddenEdgeIndexBuilder makes, and the receipt counts them.
 *
 * @module domain/services/index/NodeLifecycleIndexBuilder
 */

import type { IndexShard } from '../../artifacts/IndexShard.ts';
import { HIDDEN_EDGE_LIMIT } from '../../artifacts/HiddenEdgeRecord.ts';
import { NodeLifecycleReceipt } from '../../artifacts/NodeLifecycleReceipt.ts';
import { NodeLifecycleRecord } from '../../artifacts/NodeLifecycleRecord.ts';
import { NodeLifecycleShard } from '../../artifacts/NodeLifecycleShard.ts';
import NodeLiveDots from '../../artifacts/NodeLiveDots.ts';
import TombstonedDotLimits from '../../artifacts/TombstonedDotLimits.ts';
import { EventId } from '../../utils/EventId.ts';
import type LegacyEventId from '../../utils/LegacyEventId.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import computeShardKey from '../../utils/shardKey.ts';
import HiddenEdgeIndexBuilder from './HiddenEdgeIndexBuilder.ts';
import type WarpState from '../state/WarpState.ts';

const NODE_LIFECYCLE_RECEIPT_SHARDS = 1;

type NodeRegisterBucket = Readonly<{
  readonly registers: Map<string, EventId | LegacyEventId>;
  readonly cleared: Set<string>;
}>;

export default class NodeLifecycleIndexBuilder {
  private readonly _recordsByShard: ReadonlyMap<string, readonly NodeLifecycleRecord[]>;
  private readonly _floatingTombstones: readonly string[];
  private readonly _tombstonedDotLimits: TombstonedDotLimits;
  private readonly _hiddenEdges: HiddenEdgeIndexBuilder;
  private readonly _hiddenEdgeLimit: number;

  private constructor(fields: Readonly<{
    recordsByShard: ReadonlyMap<string, readonly NodeLifecycleRecord[]>;
    floatingTombstones: readonly string[];
    tombstonedDotLimits: TombstonedDotLimits;
    hiddenEdges: HiddenEdgeIndexBuilder;
    hiddenEdgeLimit: number;
  }>) {
    this._recordsByShard = fields.recordsByShard;
    this._floatingTombstones = Object.freeze([...fields.floatingTombstones]);
    this._tombstonedDotLimits = fields.tombstonedDotLimits;
    this._hiddenEdges = fields.hiddenEdges;
    this._hiddenEdgeLimit = fields.hiddenEdgeLimit;
    Object.freeze(this);
  }

  static fromState(state: WarpState, hiddenEdgeLimit: number = HIDDEN_EDGE_LIMIT): NodeLifecycleIndexBuilder {
    const nodesByShard = new Map<string, Map<string, NodeRegisterBucket>>();
    const bucketOf = (nodeId: string): NodeRegisterBucket => ensureNodeBucket(nodesByShard, nodeId);
    const heldTombstones = heldTombstonedDots(state);
    for (const nodeId of [...lifecycleNodeIds(state), ...heldTombstones.keys(), ...state.nodeAlive.elements()]) {
      bucketOf(nodeId);
    }
    recordNonStaleRegisters(state, bucketOf);
    return new NodeLifecycleIndexBuilder({
      recordsByShard: NodeLifecycleIndexBuilder.captureRecords(state, nodesByShard, heldTombstones),
      floatingTombstones: floatingNodeTombstones(state),
      tombstonedDotLimits: TombstonedDotLimits.of([...heldTombstones.values()].flat()),
      hiddenEdges: HiddenEdgeIndexBuilder.fromState(state, hiddenEdgeLimit),
      hiddenEdgeLimit,
    });
  }

  private static captureRecords(
    state: WarpState,
    nodesByShard: ReadonlyMap<string, ReadonlyMap<string, NodeRegisterBucket>>,
    heldTombstones: ReadonlyMap<string, readonly string[]>,
  ): ReadonlyMap<string, readonly NodeLifecycleRecord[]> {
    const recordsByShard = new Map<string, readonly NodeLifecycleRecord[]>();
    for (const [shardKey, nodes] of nodesByShard) {
      recordsByShard.set(shardKey, Object.freeze(
        [...nodes.entries()].sort(([left], [right]) => compareStrings(left, right))
          .map(([nodeId, bucket]) => new NodeLifecycleRecord({
            nodeId,
            birth: optionalEvent(state.nodeBirthEvent.get(nodeId)),
            clear: optionalEvent(state.nodeClearEvent.get(nodeId)),
            pendingRemoves: (state.nodePendingRemoveEvents.get(nodeId) ?? []).map(eventIdOf),
            registers: [...bucket.registers.entries()]
              .sort(([left], [right]) => compareStrings(left, right)),
            clearedRegisters: [...bucket.cleared].sort(compareStrings),
            tombstonedDots: heldTombstones.get(nodeId) ?? [],
            liveDots: NodeLiveDots.of(state.nodeAlive.getDots(nodeId)),
          })),
      ));
    }
    return recordsByShard;
  }

  /** Record shards and hidden edge shards plus the receipt. */
  shardCount(): number {
    return this._recordsByShard.size + this._hiddenEdges.shards.length + NODE_LIFECYCLE_RECEIPT_SHARDS;
  }

  *yieldShards(): Generator<IndexShard> {
    let nodeCount = 0;
    for (const [shardKey, records] of [...this._recordsByShard.entries()]
      .sort(([left], [right]) => compareStrings(left, right))) {
      nodeCount += records.length;
      yield new NodeLifecycleShard({ shardKey, records });
    }
    yield* this._hiddenEdges.shards;
    yield new NodeLifecycleReceipt({
      nodeCount,
      shardCount: this._recordsByShard.size,
      floatingTombstones: this._floatingTombstones,
      tombstonedDotLimits: this._tombstonedDotLimits,
      hiddenEdgeShardCount: this._hiddenEdges.shards.length,
      hiddenEdgeLimit: this._hiddenEdgeLimit,
    });
  }

}

function optionalEvent(event: EventId | undefined): EventId | null {
  return event === undefined ? null : eventIdOf(event);
}

/**
 * States restored from a snapshot or cache can hold EventIds as plain
 * records with the same fields. The record requires EventId instances.
 */
function eventIdOf(event: Pick<EventId, 'lamport' | 'writerId' | 'patchSha' | 'opIndex'>): EventId {
  return event instanceof EventId
    ? event
    : new EventId(event.lamport, event.writerId, event.patchSha, event.opIndex);
}

/**
 * Node tombstones whose dot no node entry of the state holds, ascending. A
 * causally closed state has none; they belong in the receipt because they
 * name no node.
 */
function floatingNodeTombstones(state: WarpState): readonly string[] {
  const held = new Set(state.nodeAlive.entryDotsIter());
  return [...state.nodeAlive.tombstonesIter()].filter((dot) => !held.has(dot)).sort(compareStrings);
}

/**
 * Per node, the tombstoned dots that its entry holds, ascending; nodes
 * without one are left out. A tombstoned dot is never live, so a bounded
 * read decides from its node's list that a tail add with such a dot is dead.
 * The session trie keeps the tombstone of a remove that came before its add
 * by reserving the dot under the named node (#1119), and that add can still
 * arrive as checkpoint tail.
 */
function heldTombstonedDots(state: WarpState): ReadonlyMap<string, readonly string[]> {
  const held = new Map<string, readonly string[]>();
  for (const [nodeId, dots] of state.nodeAlive.entriesIter()) {
    const tombstoned = [...dots].filter((dot) => state.nodeAlive.isTombstoned(dot)).sort(compareStrings);
    if (tombstoned.length > 0) {
      held.set(nodeId, tombstoned);
    }
  }
  return held;
}

function lifecycleNodeIds(state: WarpState): ReadonlySet<string> {
  return new Set([
    ...state.nodeBirthEvent.keys(),
    ...state.nodeClearEvent.keys(),
    ...state.nodePendingRemoveEvents.keys(),
  ]);
}

function ensureNodeBucket(
  nodesByShard: Map<string, Map<string, NodeRegisterBucket>>,
  nodeId: string,
): NodeRegisterBucket {
  const shardKey = computeShardKey(nodeId);
  const nodes = nodesByShard.get(shardKey) ?? new Map<string, NodeRegisterBucket>();
  nodesByShard.set(shardKey, nodes);
  const existing = nodes.get(nodeId);
  if (existing !== undefined) {
    return existing;
  }
  const created: NodeRegisterBucket = { registers: new Map(), cleared: new Set() };
  nodes.set(nodeId, created);
  return created;
}

function recordNonStaleRegisters(
  state: WarpState,
  bucketOf: (nodeId: string) => NodeRegisterBucket,
): void {
  for (const entry of state.nodeProperties()) {
    if (state.isStaleNodeRegister(entry.nodeId, entry.register)) {
      continue;
    }
    const bucket = bucketOf(entry.nodeId);
    bucket.registers.set(entry.key, entry.register.eventId);
    if (entry.register.cleared) {
      bucket.cleared.add(entry.key);
    }
  }
}
