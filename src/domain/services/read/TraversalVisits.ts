/** A node a traversal will expand, and its depth: its distance from the origin in steps. */
export type TraversalVisit = { readonly node: string; readonly depth: number };

/**
 * The nodes one traversal session keeps for expansion (#1052, traversal ruling 1), in the order
 * it found them, which is breadth-first order. It holds only nodes above `maxDepth`, which are
 * the nodes it expands, so the visited set and the pending frontier are one table: the frontier
 * is the part after the node being expanded. A node enters once, so it is expanded once. It
 * lives as long as its session, across pages, and grows only when a page charges the session
 * one record for the entry, so the session's record budget bounds it. One page at a time
 * changes it, because a continuation admits one successor.
 */
export default class TraversalVisits {
  readonly #order: TraversalVisit[] = [];
  readonly #index = new Map<string, number>();

  constructor() {
    Object.freeze(this);
  }

  /** How many nodes the table holds. */
  get size(): number {
    return this.#order.length;
  }

  /** The node at `index` in expansion order, or null past the end. */
  at(index: number): TraversalVisit | null {
    return this.#order[index] ?? null;
  }

  has(node: string): boolean {
    return this.#index.has(node);
  }

  /** Keeps `node` for expansion at `depth`, after every node kept before it. */
  add(node: string, depth: number): void {
    this.#index.set(node, this.#order.length);
    this.#order.push(Object.freeze({ node, depth }));
  }

  /** Whether `node` is expanded before the node at `index`: it was kept earlier. */
  expandedBefore(node: string, index: number): boolean {
    const at = this.#index.get(node);
    return at !== undefined && at < index;
  }
}
