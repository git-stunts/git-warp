import { Dot } from '../crdt/Dot.ts';
import WarpError from '../errors/WarpError.ts';
import { IndexShard } from './IndexShard.ts';
import {
  NODE_LIFECYCLE_SHARD_SCHEMA_VERSION,
  READABLE_NODE_LIFECYCLE_SCHEMA_VERSIONS,
} from './NodeLifecycleShard.ts';
import requireShardCount from './ShardCount.ts';
import TombstonedDotLimits from './TombstonedDotLimits.ts';

/**
 * Marks a checkpoint index root that carries node lifecycle records. A read
 * that finds no receipt treats the root as written without them, so a
 * missing record shard means "no record" only when the receipt is present.
 *
 * `floatingTombstones` lists, in ascending order, the encoded node dots
 * that the checkpoint state holds a tombstone for although no node entry
 * holds them. A causally closed checkpoint has none. A checkpoint taken
 * while a writer's chain had arrived without a chain it observed can: the
 * add then reaches a bounded read as a tail patch, and the tombstone here is
 * what makes that add dead in the full state. A tombstoned dot that a node
 * entry holds, such as the dot a reducer session reserves for a remove that
 * came before its add (#1119), is listed in that node's NodeLifecycleRecord
 * instead, so this list does not grow with the graph's removed nodes.
 *
 * `tombstonedDotLimits` bounds the tombstoned dots that the node entries
 * hold: see TombstonedDotLimits. A receipt of the current schema always has
 * it. A receipt of an earlier schema has null, which means "not known" and
 * never "no tombstones".
 *
 * `hiddenEdgeShardCount` counts the HiddenEdgeShards of the root (#1663), and
 * `hiddenEdgeLimit` is the most edges that one of their records lists. Records
 * under a stated limit also list the edges of a node over it under their other
 * endpoints (#1682). Both are null for a receipt that was written without the
 * limit, which means "not known" and never "no hidden edges".
 *
 * `schemaVersion` is the schema the receipt was written under: the current
 * one for a receipt this runtime builds, or a schema it still reads for a
 * decoded one.
 */
export class NodeLifecycleReceipt extends IndexShard {
  readonly nodeCount: number;
  readonly shardCount: number;
  readonly floatingTombstones: readonly string[];
  readonly tombstonedDotLimits: TombstonedDotLimits | null;
  readonly hiddenEdgeShardCount: number | null;
  readonly hiddenEdgeLimit: number | null;

  constructor({
    schemaVersion = NODE_LIFECYCLE_SHARD_SCHEMA_VERSION, nodeCount, shardCount, floatingTombstones, tombstonedDotLimits,
    hiddenEdgeShardCount, hiddenEdgeLimit,
  }: {
    schemaVersion?: number;
    nodeCount: number;
    shardCount: number;
    floatingTombstones: readonly string[];
    tombstonedDotLimits: TombstonedDotLimits | null;
    hiddenEdgeShardCount: number | null;
    hiddenEdgeLimit: number | null;
  }) {
    super({ shardKey: 'receipt', schemaVersion: requireReadableSchemaVersion(schemaVersion) });
    this.nodeCount = requireShardCount(nodeCount, 'Node lifecycle receipt nodeCount');
    this.shardCount = requireShardCount(shardCount, 'Node lifecycle receipt shardCount');
    this.floatingTombstones = requireAscendingDots(floatingTombstones);
    this.tombstonedDotLimits = requireLimits(tombstonedDotLimits, schemaVersion);
    this.hiddenEdgeShardCount = requireNullableCount(hiddenEdgeShardCount, 'hiddenEdgeShardCount');
    this.hiddenEdgeLimit = requireNullableCount(hiddenEdgeLimit, 'hiddenEdgeLimit');
    requireTogether(this.hiddenEdgeShardCount, this.hiddenEdgeLimit);
    Object.freeze(this);
  }
}

function requireNullableCount(value: number | null, field: string): number | null {
  return value === null ? null : requireShardCount(value, `Node lifecycle receipt ${field}`);
}

function requireTogether(hiddenEdgeShardCount: number | null, hiddenEdgeLimit: number | null): void {
  if ((hiddenEdgeShardCount === null) !== (hiddenEdgeLimit === null)) {
    throw new WarpError('Node lifecycle receipt must give the hidden edge shard count and limit together', 'E_INVALID_SHARD');
  }
}

/** The current schema needs the limits, and an earlier schema cannot carry them. */
function requireLimits(limits: TombstonedDotLimits | null, schemaVersion: number): TombstonedDotLimits | null {
  const hasLimits = limits instanceof TombstonedDotLimits;
  if (hasLimits !== (schemaVersion === NODE_LIFECYCLE_SHARD_SCHEMA_VERSION)) {
    throw new WarpError('Node lifecycle receipt tombstoned dot limits do not match its schema', 'E_INVALID_SHARD', {
      context: { schemaVersion },
    });
  }
  return limits;
}

function requireReadableSchemaVersion(schemaVersion: number): number {
  if (!READABLE_NODE_LIFECYCLE_SCHEMA_VERSIONS.has(schemaVersion)) {
    throw new WarpError('Unsupported node lifecycle receipt schema version', 'E_INVALID_SHARD', {
      context: { schemaVersion },
    });
  }
  return schemaVersion;
}

function requireAscendingDots(dots: readonly string[]): readonly string[] {
  let previous: string | null = null;
  for (const dot of dots) {
    Dot.decode(dot);
    if (previous !== null && previous >= dot) {
      throw new WarpError('Node lifecycle receipt floating tombstones must be strictly ascending', 'E_INVALID_SHARD');
    }
    previous = dot;
  }
  return Object.freeze([...dots]);
}
