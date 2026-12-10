import OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import type { Plurality } from '../../api/PluralityRuntime.ts';
import TraversalDirection from '../../api/TraversalDirection.ts';
import type TraversalAperture from '../../api/TraversalAperture.ts';
import type { ConeDirection } from '../cone/ConeRecordKey.ts';
import NeighbourhoodRule, { type EdgeEnds } from './NeighbourhoodRule.ts';
import type TraversalVisits from './TraversalVisits.ts';

const ENTRY_RECORDS = 1;
const NOTHING_RETAINED = 0;

type Expansion = {
  readonly aperture: TraversalAperture;
  readonly visits: TraversalVisits;
  /** The node being expanded, its depth, and its place in expansion order. */
  readonly node: string;
  readonly depth: number;
  readonly index: number;
};

/**
 * The rule for expanding one node of a traversal (#1052, traversal rulings 1 to 3). It walks the
 * directions of the aperture and reads only edges whose label the aperture admits, judged from
 * the edge's key. Every qualifying edge is emitted, also an edge to a node already reached, so
 * the answer is not a spanning tree. When both directions are walked, an edge whose other end
 * was expanded earlier was emitted there, so it is not read again: an edge is emitted once.
 * Each reading's depth is this node's depth plus one. A node it reaches above `maxDepth` that
 * the session does not hold yet is kept for expansion, for one record of the session's budget.
 */
export default class TraversalRule extends NeighbourhoodRule {
  readonly walks: readonly [ConeDirection, ...ConeDirection[]];
  readonly #expansion: Expansion;

  constructor(expansion: Expansion) {
    super();
    this.walks = expansion.aperture.direction.walks;
    this.#expansion = Object.freeze({ ...expansion });
    Object.freeze(this);
  }

  reads(direction: ConeDirection, ends: EdgeEnds): boolean {
    const { aperture, visits, index } = this.#expansion;
    return aperture.labels.admits(ends.label)
      && this.readsSelfLoopHere(direction, ends)
      && !(aperture.direction === TraversalDirection.BOTH && visits.expandedBefore(this.#other(ends), index));
  }

  reading(ends: EdgeEnds, plurality: readonly Plurality[]): OpticEdgeReading {
    return new OpticEdgeReading({ ...ends, present: true, plurality, depth: this.#expansion.depth + 1 });
  }

  retains(reading: OpticEdgeReading): number {
    return this.#keeps(this.#other(reading)) ? ENTRY_RECORDS : NOTHING_RETAINED;
  }

  reached(reading: OpticEdgeReading): void {
    const other = this.#other(reading);
    if (this.#keeps(other)) {
      this.#expansion.visits.add(other, this.#expansion.depth + 1);
    }
  }

  /** The end of an edge that is not the node being expanded; the node itself for a self-loop. */
  #other(ends: EdgeEnds): string {
    return ends.from === this.#expansion.node ? ends.to : ends.from;
  }

  /** Whether the session keeps `node` for expansion: it is above `maxDepth` and not kept yet. */
  #keeps(node: string): boolean {
    const { aperture, visits, depth } = this.#expansion;
    return depth + 1 < aperture.maxDepth && !visits.has(node);
  }
}
