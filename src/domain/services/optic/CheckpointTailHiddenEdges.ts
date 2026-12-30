import type { HiddenEdgeRecord, HiddenEdgeScope } from '../../artifacts/HiddenEdgeRecord.ts';
import QueryError from '../../errors/QueryError.ts';
import type { KnownHiddenEdges } from './CheckpointShardFactReader.ts';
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

type HiddenEdgeEvidence = Readonly<{ known: KnownHiddenEdges | null; shards: readonly ReadIdentityIndexShard[] }>;

type Refusal = Readonly<{ reason: OpticReadFailureCauseValue; detail: string }>;

const NOTHING_ADDED: HiddenEdgeEvidence = Object.freeze({ known: { records: new Map(), limit: 0 }, shards: [] });
const NOT_KNOWN: Refusal = Object.freeze({
  reason: 'tail-node-add-needs-checkpoint-lifecycle-witnesses',
  detail: 'The tail adds a node, and the checkpoint does not know its hidden edges.',
});

/**
 * The checkpoint's hidden edges that the tail can show again (#1663).
 *
 * The checkpoint index lists an edge only while both of its endpoints are
 * live, so a node that the tail adds can show an edge that no page lists. The
 * read loads the hidden edge shards of the nodes that the tail adds, once for
 * all the pages of a traversal. When one of them is over the limit, its record
 * lists no edge, and the record of the node of the page decides (#1682). A
 * page whose node such an edge joins is refused.
 */
export default class CheckpointTailHiddenEdges {
  readonly #request: HiddenEdgeRequest;
  readonly #addedNodes: ReadonlySet<string>;
  readonly #added: HiddenEdgeEvidence;

  private constructor(request: HiddenEdgeRequest, addedNodes: ReadonlySet<string>, added: HiddenEdgeEvidence) {
    this.#request = request;
    this.#addedNodes = addedNodes;
    this.#added = added;
    Object.freeze(this);
  }

  static async read(request: HiddenEdgeRequest): Promise<CheckpointTailHiddenEdges> {
    const addedNodes = CheckpointTailNodeScan.addedNodes(request.tail.entries);
    const added = addedNodes.size === 0
      ? NOTHING_ADDED
      : await request.shardReader.readHiddenEdges(request.basis, addedNodes);
    return new CheckpointTailHiddenEdges(request, addedNodes, added);
  }

  /** The shards that show it. Throws when the tail can show an edge of the node that the checkpoint hides. */
  async requireNoneShown(nodeId: string, scope: HiddenEdgeScope): Promise<readonly ReadIdentityIndexShard[]> {
    const own = await this.#ownEvidence(nodeId);
    const refusal = this.#refusal(nodeId, scope, own.known?.records.get(nodeId));
    if (refusal === null || !(await this.#canBeLive(nodeId))) {
      return [...this.#added.shards, ...own.shards];
    }
    throw refusalError(this.#request.graphName, refusal);
  }

  /** The record of the node itself, read only when a node that the tail adds is over the limit. */
  async #ownEvidence(nodeId: string): Promise<HiddenEdgeEvidence> {
    const needed = [...this.#added.known?.records.values() ?? []].some((record) => record.edges === null);
    return needed ? await this.#request.shardReader.readHiddenEdges(this.#request.basis, [nodeId]) : NOTHING_ADDED;
  }

  #refusal(nodeId: string, scope: HiddenEdgeScope, own: HiddenEdgeRecord | undefined): Refusal | null {
    if (this.#added.known === null) {
      return NOT_KNOWN;
    }
    const { records, limit } = this.#added.known;
    const shown = [...records.values()].find((record) => showsEdge(record, { nodeId, scope, own }));
    return shown === undefined ? null : {
      reason: 'tail-neighborhood-needs-adjacency-witnesses',
      detail: shown.edges === null
        ? `The tail adds node "${shown.nodeId}", which has more hidden edges at the checkpoint than the limit of ${String(limit)}.`
        : `The tail adds node "${shown.nodeId}", which shows an edge that the checkpoint hides.`,
    };
  }

  /** A node that is absent at the checkpoint and that the tail does not add has no visible edge. */
  async #canBeLive(nodeId: string): Promise<boolean> {
    return this.#addedNodes.has(nodeId) || await this.#request.shardReader.readNodeAlive(this.#request.basis, nodeId);
  }
}

/** Whether the added node of `record` shows an edge in scope of the node that is read, whose own record is `own`. */
function showsEdge(record: HiddenEdgeRecord, { nodeId, scope, own }: Readonly<{
  nodeId: string;
  scope: HiddenEdgeScope;
  own: HiddenEdgeRecord | undefined;
}>): boolean {
  if (record.nodeId === nodeId) {
    return record.hasEdge(scope);
  }
  return record.edges === null ? own?.hasEdge(scope, record.nodeId) ?? false : record.joins(nodeId, scope);
}

function refusalError(graphName: string, { reason, detail }: Refusal): QueryError {
  const command = `git warp repair --lane ${graphName} --action materialization`;
  return new QueryError(`No bounded checkpoint-tail optic basis is available. ${detail} To make a new checkpoint, run \`${command}\`.`, {
    code: QueryError.E_OPTIC_NO_BOUNDED_BASIS,
    context: { graphName, reason },
  });
}
