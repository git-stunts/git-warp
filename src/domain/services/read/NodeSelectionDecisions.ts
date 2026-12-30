import type NodeSelectionDecision from './NodeSelectionDecision.ts';

/** The adds that the kept decisions of one page may hold together. */
const MAX_KEPT_ADDS = 65_536;

/**
 * The nodes that one page of a node selection decided last (#816 S4), so a later add of the
 * same node neither reads nor scans its record again. The kept records hold at most `maxAdds`
 * adds together; the node decided last always stays, because its record is in memory anyway.
 */
export default class NodeSelectionDecisions {
  readonly #maxAdds: number;
  /** By node id, the node used longest ago first. */
  readonly #kept = new Map<string, NodeSelectionDecision>();
  #adds = 0;

  constructor(maxAdds = MAX_KEPT_ADDS) {
    this.#maxAdds = maxAdds;
    Object.freeze(this);
  }

  /** The kept decision of a node, which becomes the one used last, or null. */
  recall(nodeId: string): NodeSelectionDecision | null {
    const decision = this.#kept.get(nodeId);
    if (decision === undefined) {
      return null;
    }
    this.#kept.delete(nodeId);
    this.#kept.set(nodeId, decision);
    return decision;
  }

  /** Keeps the decision of a node that is not kept, and drops the nodes used longest ago that no longer fit. */
  keep(decision: NodeSelectionDecision): void {
    this.#kept.set(decision.record.nodeId, decision);
    this.#adds += decision.adds;
    for (const [nodeId, oldest] of this.#kept) {
      if (this.#adds <= this.#maxAdds || oldest === decision) {
        return;
      }
      this.#kept.delete(nodeId);
      this.#adds -= oldest.adds;
    }
  }
}
