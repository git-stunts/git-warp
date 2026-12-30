import WarpError from '../errors/WarpError.ts';

/** The other endpoint and the label of an edge. */
export type HiddenEdgeEnd = readonly [neighborId: string, label: string];

/** Which edges a neighborhood read asks for. No label means every label. */
export type HiddenEdgeScope = Readonly<{ direction: 'in' | 'out' | 'both'; labels: readonly string[] }>;

/** The most hidden edges that one record lists. Above it the record has `edges: null`. */
export const HIDDEN_EDGE_LIMIT = 1024;

type HiddenEdges = Readonly<{ out: readonly HiddenEdgeEnd[]; in: readonly HiddenEdgeEnd[] }>;

const REVERSED = Object.freeze({ in: 'out', out: 'in', both: 'both' } as const);

/**
 * The hidden edges of one node at a checkpoint (#1663).
 *
 * An edge is hidden when it is live and one of its endpoints is absent. A
 * node remove can leave the edges of the node in place, and an edge can come
 * before its node. The other index shards hold visible edges only, so this
 * record is what tells a read that a later add of the node shows an edge.
 *
 * `out` lists the edges that start at the node, `in` the edges that end at
 * it. `edges` is null when the node has more than HIDDEN_EDGE_LIMIT of them:
 * then the record means "not known" and never "none".
 *
 * The record of an absent node covers all its hidden edges. A live node has a
 * record only for the hidden edges that it shares with nodes over the limit,
 * whose own records list nothing (#1682). A read of the live node then still
 * knows whether such a node joins it.
 */
export class HiddenEdgeRecord {
  readonly nodeId: string;
  readonly edges: HiddenEdges | null;

  constructor({ nodeId, edges }: Readonly<{ nodeId: string; edges: HiddenEdges | null }>) {
    this.nodeId = requireText(nodeId, 'nodeId');
    this.edges = edges === null ? null : requireEdges(edges);
    Object.freeze(this);
  }

  /** Whether an edge in scope starts or ends at the node, or joins it to `neighborId`; true when the record does not know. */
  hasEdge({ direction, labels }: HiddenEdgeScope, neighborId: string | null = null): boolean {
    return this.#some(direction, labels, neighborId);
  }

  /** Whether an edge in scope, seen from `neighborId`, joins it to the node; true when the record does not know. */
  joins(neighborId: string, { direction, labels }: HiddenEdgeScope): boolean {
    return this.#some(REVERSED[direction], labels, neighborId);
  }

  #some(direction: HiddenEdgeScope['direction'], labels: readonly string[], neighborId: string | null): boolean {
    if (this.edges === null) {
      return true;
    }
    const ends = [...(direction === 'in' ? [] : this.edges.out), ...(direction === 'out' ? [] : this.edges.in)];
    return ends.some(([end, label]) => (neighborId === null || end === neighborId)
      && (labels.length === 0 || labels.includes(label)));
  }
}

function requireEdges(edges: HiddenEdges): HiddenEdges {
  const count = edges.out.length + edges.in.length;
  if (count === 0 || count > HIDDEN_EDGE_LIMIT) {
    throw recordError(`must list 1 to ${String(HIDDEN_EDGE_LIMIT)} edges`);
  }
  return Object.freeze({ out: requireEnds(edges.out), in: requireEnds(edges.in) });
}

function requireEnds(ends: readonly HiddenEdgeEnd[]): readonly HiddenEdgeEnd[] {
  let previous = '';
  return Object.freeze(ends.map(([neighborId, label]) => {
    const key = `${requireText(neighborId, 'neighborId')}\0${requireText(label, 'label')}`;
    if (previous >= key) {
      throw recordError('must list each edge once, in ascending order');
    }
    previous = key;
    return Object.freeze([neighborId, label] as const);
  }));
}

function requireText(value: string, field: string): string {
  if (typeof value !== 'string' || value.includes('\0')) {
    throw recordError(`${field} must be a string without NUL`);
  }
  return value;
}

function recordError(message: string): WarpError {
  return new WarpError(`Hidden edge record ${message}`, 'E_INVALID_SHARD');
}
