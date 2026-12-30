import { IndexShard } from './IndexShard.ts';
import requireRoaringShardBytes from './RoaringShardBytes.ts';
import requireShardCount from './ShardCount.ts';
import requireShardIdEntries from './ShardIdEntries.ts';

/** Node-to-global-ID mappings + alive bitmap for a shard. */
export class MetaShard extends IndexShard {
  readonly nodeToGlobal: Array<[string, number]>;
  readonly nextLocalId: number;
  readonly alive: Uint8Array;

  constructor({ shardKey, schemaVersion = 1, nodeToGlobal, nextLocalId, alive }: {
    shardKey: string;
    schemaVersion?: number;
    nodeToGlobal: Array<[string, number]>;
    nextLocalId: number;
    alive: Uint8Array;
  }) {
    super({ shardKey, schemaVersion });
    this.nodeToGlobal = requireShardIdEntries(nodeToGlobal, 'MetaShard nodeToGlobal');
    this.nextLocalId = requireShardCount(nextLocalId, 'MetaShard nextLocalId');
    this.alive = requireRoaringShardBytes(alive);
    Object.freeze(this);
  }
}
