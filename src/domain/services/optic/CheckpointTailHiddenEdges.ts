import type { HiddenEdgeRecord, HiddenEdgeScope } from '../../artifacts/HiddenEdgeRecord.ts';
import QueryError from '../../errors/QueryError.ts';
import type { KnownHiddenEdges } from './CheckpointShardFactReader.ts';
import type CheckpointShardFactReader from './CheckpointShardFactReader.ts';
import type { CheckpointTailIndexBasis } from './CheckpointTailBasisLoader.ts';
import type CheckpointTailNodeDots from './CheckpointTailNodeDots.ts';
import type { OpticReadFailureCauseValue } from './OpticReadFailureCause.ts';
import type { ReadIdentityIndexShard } from './ReadIdentity.ts';

type HiddenEdgeRequest = Readonly<{
  graphName: string;
  basis: CheckpointTailIndexBasis;
  shardReader: CheckpointShardFactReader;
  /** The node dots that the tail adds and removes. */
  tailDots: CheckpointTailNodeDots;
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
 *
 * A node that is live at the checkpoint has a record too, when an absent node
 * over the limit joins it. An add of the live node shows none of those edges:
 * the absent node hides them, and its own record decides when the tail adds it.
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
    const addedNodes = request.tailDots.addedNodes();
    const added = addedNodes.size === 0
      ? NOTHING_ADDED
      : await request.shardReader.readHiddenEdges(request.basis, addedNodes);
    return new CheckpointTailHiddenEdges(request, addedNodes, added);
  }

  /** The shards that show it. Throws when the tail can show an edge of the node that the checkpoint hides. */
  async requireNoneShown(nodeId: string, scope: HiddenEdgeScope): Promise<readonly ReadIdentityIndexShard[]> {
    const { known, shards } = this.#added;
    if (known === null) {
      return await this.#requireNeverLive(nodeId);
    }
    const added = [...known.records.values()];
    const own = await this.#ownEvidence(nodeId, added);
    const showing = added.filter((record) => showsEdge(record, { nodeId, scope, own: own.known?.records.get(nodeId) }));
    const evidence = [...shards, ...own.shards];
    if (showing.length === 0 || !(await this.#canBeLive(nodeId))) {
      return evidence;
    }
    return [...evidence, ...await this.#requireLiveBefore(ownFirst(showing, nodeId), known.limit)];
  }

  /** Without known hidden edges, only a node that cannot be live has an answer. */
  async #requireNeverLive(nodeId: string): Promise<readonly ReadIdentityIndexShard[]> {
    if (await this.#canBeLive(nodeId)) {
      throw refusalError(this.#request.graphName, NOT_KNOWN);
    }
    return this.#added.shards;
  }

  /** The shards that show each node of the records live at the checkpoint. Throws for the first one that was absent. */
  async #requireLiveBefore(records: readonly HiddenEdgeRecord[], limit: number): Promise<readonly ReadIdentityIndexShard[]> {
    const { basis, graphName, shardReader } = this.#request;
    const shards: ReadIdentityIndexShard[] = [];
    for (const record of records) {
      if (!(await shardReader.readNodeAlive(basis, record.nodeId))) {
        throw refusalError(graphName, shownBy(record, limit));
      }
      shards.push(...shardReader.nodeLivenessShardIdentities(basis, record.nodeId));
    }
    return shards;
  }

  /** The record of the node itself, read only when a node that the tail adds is over the limit. */
  async #ownEvidence(nodeId: string, added: readonly HiddenEdgeRecord[]): Promise<HiddenEdgeEvidence> {
    return added.some((record) => record.edges === null) ? await this.#request.shardReader.readHiddenEdges(this.#request.basis, [nodeId]) : NOTHING_ADDED;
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

/** The record of the node that is read decides without the others: an over-limit node can join very many live ones. */
function ownFirst(records: readonly HiddenEdgeRecord[], nodeId: string): readonly HiddenEdgeRecord[] {
  return [...records.filter((record) => record.nodeId === nodeId), ...records.filter((record) => record.nodeId !== nodeId)];
}

function shownBy({ nodeId, edges }: HiddenEdgeRecord, limit: number): Refusal {
  return {
    reason: 'tail-neighborhood-needs-adjacency-witnesses',
    detail: edges === null
      ? `The tail adds node "${nodeId}", which has more hidden edges at the checkpoint than the limit of ${String(limit)}.`
      : `The tail adds node "${nodeId}", which shows an edge that the checkpoint hides.`,
  };
}

function refusalError(graphName: string, { reason, detail }: Refusal): QueryError {
  const command = `git warp repair --lane ${graphName} --action materialization`;
  return new QueryError(`No bounded checkpoint-tail optic basis is available. ${detail} To make a new checkpoint, run \`${command}\`.`, {
    code: QueryError.E_OPTIC_NO_BOUNDED_BASIS,
    context: { graphName, reason },
  });
}
