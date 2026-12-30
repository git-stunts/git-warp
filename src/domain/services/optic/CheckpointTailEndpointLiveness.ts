import { Dot } from '../../crdt/Dot.ts';
import QueryError from '../../errors/QueryError.ts';
import type { EventId } from '../../utils/EventId.ts';
import type { CheckpointNodeLifecycleRecord } from './CheckpointShardFactReader.ts';
import type CheckpointShardFactReader from './CheckpointShardFactReader.ts';
import { readCheckpointNodeBirthDot } from './CheckpointNodeBirthDot.ts';
import type { CheckpointTailIndexBasis } from './CheckpointTailBasisLoader.ts';
import CheckpointTailNodeScan, { type CheckpointNodeLiveness } from './CheckpointTailNodeScan.ts';
import type CheckpointTailOpticSource from './CheckpointTailOpticSource.ts';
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
 * read. Otherwise each endpoint needs a dot that the tail did not remove
 * (#1648). When the read finds none, it refuses.
 */
export default class CheckpointTailEndpointLiveness {
  readonly #source: CheckpointTailOpticSource;
  readonly #shardReader: CheckpointShardFactReader;

  constructor(options: Readonly<{ source: CheckpointTailOpticSource; shardReader: CheckpointShardFactReader }>) {
    this.#source = options.source;
    this.#shardReader = options.shardReader;
    Object.freeze(this);
  }

  /** The shards that show the endpoints live. Throws when one endpoint is not shown live. */
  async requireLive({ basis, endpoints, tail }: EndpointRequest): Promise<readonly ReadIdentityIndexShard[]> {
    const removedDots = CheckpointTailNodeScan.removedDots(tail.entries);
    if (removedDots.size === 0) {
      return [];
    }
    const shards: ReadIdentityIndexShard[] = [];
    for (const [nodeId, lifecycle] of await this.#shardReader.readNodeLifecycles(basis, endpoints)) {
      if (lifecycle.kind === 'unwitnessed' || !(await this.#isLive({ nodeId, lifecycle, tail, removedDots }))) {
        this.#refuse();
      }
      shards.push(...this.#shardReader.nodeLifecycleShardIdentities(basis, nodeId));
    }
    return shards;
  }

  async #isLive({ nodeId, lifecycle, tail, removedDots }: Readonly<{
    nodeId: string;
    lifecycle: WitnessedLifecycle;
    tail: TailWitnessScan;
    removedDots: ReadonlySet<string>;
  }>): Promise<boolean> {
    const birth = lifecycle.record?.birth ?? null;
    if (birth !== null && keepsBirthDot(birth, [removedDots, lifecycle.floatingTombstones])) {
      return true;
    }
    const checkpoint: CheckpointNodeLiveness = {
      alive: true,
      tombstones: lifecycle.floatingTombstones,
      dotLimits: lifecycle.tombstonedDotLimits,
      birthDot: await readCheckpointNodeBirthDot({
        source: this.#source, nodeId, baseAlive: true, birth, tailEntries: tail.entries,
      }),
    };
    return CheckpointTailNodeScan.scan(tail.entries, nodeId).livenessAfter(checkpoint) === 'alive';
  }

  #refuse(): never {
    throw new QueryError('No bounded checkpoint-tail optic basis is available.', {
      code: QueryError.E_OPTIC_NO_BOUNDED_BASIS,
      context: { graphName: this.#source.graphName, reason: 'tail-node-remove-needs-raw-liveness-witnesses' },
    });
  }
}

/** A writer adds only its own dots, so a birth dot stays when no removed dot has its writer. This needs no patch read. */
function keepsBirthDot(birth: EventId, removed: readonly ReadonlySet<string>[]): boolean {
  return !removed.some((dots) => [...dots].some((dot) => Dot.decode(dot).writerId === birth.writerId));
}
