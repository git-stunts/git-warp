import type { HiddenEdgeRecord, HiddenEdgeScope } from '../../artifacts/HiddenEdgeRecord.ts';
import QueryError from '../../errors/QueryError.ts';
import type CheckpointShardFactReader from './CheckpointShardFactReader.ts';
import type { CheckpointTailIndexBasis } from './CheckpointTailBasisLoader.ts';
import CheckpointTailNodeScan from './CheckpointTailNodeScan.ts';
import type { OpticReadFailureCauseValue } from './OpticReadFailureCause.ts';
import type { ReadIdentityIndexShard } from './ReadIdentity.ts';
import type { TailWitnessScan } from './CheckpointTailWitnessScan.ts';

type HiddenEdgeRequest = Readonly<{
  graphName: string;
  basis: CheckpointTailIndexBasis;
  shardReader: CheckpointShardFactReader;
  /** The tail patches that add a node or remove a node dot. */
  tail: TailWitnessScan;
}>;

/**
 * The checkpoint's hidden edges that the tail can show again (#1663).
 *
 * The checkpoint index lists an edge only while both of its endpoints are
 * live, so a node that the tail adds can show an edge that no page lists. The
 * read loads the hidden edge shards of the nodes that the tail adds, and no
 * others, once for all the pages of a traversal. A page whose node such an
 * edge joins is refused.
 */
export default class CheckpointTailHiddenEdges {
  /** The shards that the answers depend on. */
  readonly shards: readonly ReadIdentityIndexShard[];
  readonly #request: HiddenEdgeRequest;
  readonly #addedNodes: ReadonlySet<string>;
  /** Null when the checkpoint does not know its hidden edges. */
  readonly #records: ReadonlyMap<string, HiddenEdgeRecord> | null;

  private constructor(request: HiddenEdgeRequest, addedNodes: ReadonlySet<string>, evidence: Readonly<{
    records: ReadonlyMap<string, HiddenEdgeRecord> | null;
    shards: readonly ReadIdentityIndexShard[];
  }>) {
    this.#request = request;
    this.#addedNodes = addedNodes;
    this.#records = evidence.records;
    this.shards = evidence.shards;
    Object.freeze(this);
  }

  static async read(request: HiddenEdgeRequest): Promise<CheckpointTailHiddenEdges> {
    const addedNodes = CheckpointTailNodeScan.addedNodes(request.tail.entries);
    const evidence = addedNodes.size === 0
      ? { records: new Map<string, HiddenEdgeRecord>(), shards: [] }
      : await request.shardReader.readHiddenEdges(request.basis, addedNodes);
    return new CheckpointTailHiddenEdges(request, addedNodes, evidence);
  }

  /** Throws when the tail can show an edge of the node that the checkpoint hides. */
  async requireNoneShown(nodeId: string, scope: HiddenEdgeScope): Promise<void> {
    const cause = this.#causeOfRefusal(nodeId, scope);
    if (cause === null || !(await this.#canBeLive(nodeId))) {
      return;
    }
    throw new QueryError('No bounded checkpoint-tail optic basis is available.', {
      code: QueryError.E_OPTIC_NO_BOUNDED_BASIS,
      context: { graphName: this.#request.graphName, reason: cause },
    });
  }

  #causeOfRefusal(nodeId: string, scope: HiddenEdgeScope): OpticReadFailureCauseValue | null {
    if (this.#records === null) {
      return 'tail-node-add-needs-checkpoint-lifecycle-witnesses';
    }
    const shown = [...this.#records.values()]
      .some((record) => (record.nodeId === nodeId ? record.hasEdge(scope) : record.joins(nodeId, scope)));
    return shown ? 'tail-neighborhood-needs-adjacency-witnesses' : null;
  }

  /** A node that is absent at the checkpoint and that the tail does not add has no visible edge. */
  async #canBeLive(nodeId: string): Promise<boolean> {
    return this.#addedNodes.has(nodeId) || await this.#request.shardReader.readNodeAlive(this.#request.basis, nodeId);
  }
}
