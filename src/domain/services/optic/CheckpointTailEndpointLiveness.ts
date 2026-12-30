import QueryError from '../../errors/QueryError.ts';
import type { CheckpointNodeLifecycleRecord } from './CheckpointShardFactReader.ts';
import type CheckpointShardFactReader from './CheckpointShardFactReader.ts';
import type { CheckpointTailIndexBasis } from './CheckpointTailBasisLoader.ts';
import CheckpointTailNodeScan from './CheckpointTailNodeScan.ts';
import type { ReadIdentityIndexShard } from './ReadIdentity.ts';
import type { TailWitnessScan } from './CheckpointTailWitnessScan.ts';

type WitnessedLifecycle = Extract<CheckpointNodeLifecycleRecord, { kind: 'witnessed' }>;

type EndpointRequest = Readonly<{
  basis: CheckpointTailIndexBasis;
  /** The nodes that a page's edges join. Each one is live at the checkpoint. */
  endpoints: ReadonlySet<string>;
  /** The tail patches that add a node or remove a node dot. */
  tail: TailWitnessScan;
}>;

/**
 * Shows that the endpoints of a checkpoint neighborhood page are still live
 * after the tail (#1663).
 *
 * An edge is visible only while both of its endpoints are live, and the
 * checkpoint index holds only visible edges. A node remove leaves the edges
 * of the node in place when its writer did not see them, or did not ask to
 * remove them, so the tail can hide an edge without an edge operation.
 *
 * Without a node remove in the tail the endpoints stay live, and nothing is
 * read. Otherwise the lifecycle record of each endpoint must
 * list a live dot that the tail did not remove (#1648). When the read finds none, it refuses.
 */
export default class CheckpointTailEndpointLiveness {
  readonly #graphName: string;
  readonly #shardReader: CheckpointShardFactReader;

  constructor(options: Readonly<{ graphName: string; shardReader: CheckpointShardFactReader }>) {
    this.#graphName = options.graphName;
    this.#shardReader = options.shardReader;
    Object.freeze(this);
  }

  /** The shards that show the endpoints live. Throws when one endpoint is not shown live. */
  async requireLive({ basis, endpoints, tail }: EndpointRequest): Promise<readonly ReadIdentityIndexShard[]> {
    if (CheckpointTailNodeScan.removedDots(tail.entries).size === 0) {
      return [];
    }
    const shards: ReadIdentityIndexShard[] = [];
    for (const [nodeId, lifecycle] of await this.#shardReader.readNodeLifecycles(basis, endpoints)) {
      if (lifecycle.kind === 'unwitnessed' || !staysLive(nodeId, lifecycle, tail)) {
        this.#refuse();
      }
      shards.push(...this.#shardReader.nodeLifecycleShardIdentities(basis, nodeId));
    }
    return shards;
  }

  #refuse(): never {
    throw new QueryError('No bounded checkpoint-tail optic basis is available.', {
      code: QueryError.E_OPTIC_NO_BOUNDED_BASIS,
      context: { graphName: this.#graphName, reason: 'tail-node-remove-needs-raw-liveness-witnesses' },
    });
  }
}

function staysLive(nodeId: string, lifecycle: WitnessedLifecycle, tail: TailWitnessScan): boolean {
  return CheckpointTailNodeScan.scan(tail.entries, nodeId).livenessAfter({
    alive: true,
    tombstones: lifecycle.floatingTombstones,
    dotLimits: lifecycle.tombstonedDotLimits,
    liveDots: lifecycle.liveDots,
  }) === 'alive';
}
