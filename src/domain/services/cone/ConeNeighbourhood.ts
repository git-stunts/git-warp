import type WarpState from '../state/WarpState.ts';
import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import type ConeNodeRecord from './ConeNodeRecord.ts';
import ConeRecordKey from './ConeRecordKey.ts';
import { hydrateConeState } from './ConeStateHydration.ts';

/**
 * The records that decide one node's neighbourhood: the node, every live edge
 * incident to it, and the other endpoint of each edge (for liveness).
 * The state it hydrates answers questions about this node and its incident
 * edges exactly as a full reduction would.
 */
export default class ConeNeighbourhood {
  readonly node: ConeNodeRecord;
  readonly edges: readonly ConeEdgeRecord[];
  readonly neighbours: readonly ConeNodeRecord[];
  /**
   * The records the selection reads opened to find the live edges (#816 S2):
   * directory records, blocks, address pages, and the record of every edge the
   * indexes named, which holds each live edge's record (#1288).
   */
  readonly selectionKeys: readonly ConeRecordKey[];

  constructor(fields: {
    readonly node: ConeNodeRecord;
    readonly edges: readonly ConeEdgeRecord[];
    readonly neighbours: readonly ConeNodeRecord[];
    readonly selectionKeys: readonly ConeRecordKey[];
  }) {
    this.node = fields.node;
    this.edges = Object.freeze([...fields.edges]);
    this.neighbours = Object.freeze([...fields.neighbours]);
    this.selectionKeys = Object.freeze([...fields.selectionKeys]);
    Object.freeze(this);
  }

  /** A state holding exactly these records. */
  state(): WarpState {
    return hydrateConeState([this.node, ...this.neighbours], this.edges);
  }

  /** Every record key this neighbourhood was read from. */
  recordKeys(): readonly ConeRecordKey[] {
    return Object.freeze([
      this.node.key(),
      ...this.selectionKeys,
      ...this.neighbours.map((neighbour) => ConeRecordKey.forNode(neighbour.nodeId)),
    ]);
  }
}
