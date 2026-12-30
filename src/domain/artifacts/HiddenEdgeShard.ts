import WarpError from '../errors/WarpError.ts';
import { HiddenEdgeRecord } from './HiddenEdgeRecord.ts';
import { IndexShard } from './IndexShard.ts';
import { NODE_LIFECYCLE_SHARD_SCHEMA_VERSION } from './NodeLifecycleShard.ts';

/**
 * The hidden edge records for the absent nodes of one index shard key, in
 * ascending node id order. It is a member of the node lifecycle family: the
 * NodeLifecycleReceipt of the root counts these shards, so a missing shard
 * means "no hidden edge" only when the count matches.
 */
export class HiddenEdgeShard extends IndexShard {
  readonly records: readonly HiddenEdgeRecord[];

  constructor({ shardKey, records }: Readonly<{ shardKey: string; records: readonly HiddenEdgeRecord[] }>) {
    super({ shardKey, schemaVersion: NODE_LIFECYCLE_SHARD_SCHEMA_VERSION });
    this.records = requireAscending(records);
    Object.freeze(this);
  }
}

function requireAscending(records: readonly HiddenEdgeRecord[]): readonly HiddenEdgeRecord[] {
  let previous: string | null = null;
  for (const record of records) {
    if (!(record instanceof HiddenEdgeRecord)) {
      throw new WarpError('Hidden edge shard records must be HiddenEdgeRecord values', 'E_INVALID_SHARD');
    }
    if (previous !== null && previous >= record.nodeId) {
      throw new WarpError('Hidden edge shard records must be unique and ascending', 'E_INVALID_SHARD');
    }
    previous = record.nodeId;
  }
  return Object.freeze([...records]);
}
