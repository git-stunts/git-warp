import WarpError from '../errors/WarpError.ts';
import { IndexShard } from './IndexShard.ts';
import requireShardCount from './ShardCount.ts';

/** Build metadata receipt. */
export class ReceiptShard extends IndexShard {
  readonly version: number;
  readonly nodeCount: number;
  readonly labelCount: number;
  readonly shardCount: number;

  constructor({ shardKey = 'receipt', schemaVersion = 1, version, nodeCount, labelCount, shardCount }: {
    shardKey?: string;
    schemaVersion?: number;
    version: number;
    nodeCount: number;
    labelCount: number;
    shardCount: number;
  }) {
    super({ shardKey, schemaVersion });
    this.version = requireVersion(version);
    this.nodeCount = requireShardCount(nodeCount, 'ReceiptShard nodeCount');
    this.labelCount = requireShardCount(labelCount, 'ReceiptShard labelCount');
    this.shardCount = requireShardCount(shardCount, 'ReceiptShard shardCount');
    Object.freeze(this);
  }
}

function requireVersion(version: number): number {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new WarpError('ReceiptShard version must be a positive integer', 'E_INVALID_SHARD');
  }
  return version;
}
