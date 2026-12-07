import type OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import type { Plurality } from '../../api/PluralityRuntime.ts';
import type { ConeDirection } from '../cone/ConeRecordKey.ts';
import ConeNeighbourhoodCursor from './ConeNeighbourhoodCursor.ts';

/** The ends and label of an edge, which its key names, so a rule can decide before any record is read. */
export type EdgeEnds = { readonly from: string; readonly to: string; readonly label: string };

/**
 * What one walk of a node's neighbourhood reads and emits (#1052): the directions it walks,
 * which edges it reads, judged from their keys alone before any record, what reading a visible
 * edge gives, and the records it charges to keep what an emitted edge reached. The edges-around
 * question and each node a traversal expands have their own rule.
 */
export default abstract class NeighbourhoodRule {
  /** The adjacency directions the walk reads, in order. */
  abstract readonly walks: readonly [ConeDirection, ...ConeDirection[]];

  /** Whether the walk reads the edge with `ends` that it found in its `direction` index. */
  abstract reads(direction: ConeDirection, ends: EdgeEnds): boolean;

  /** The reading of a visible edge. */
  abstract reading(ends: EdgeEnds, plurality: readonly Plurality[]): OpticEdgeReading;

  /** Records to charge, before the edge is emitted, for what keeping it reached costs the session. */
  abstract retains(reading: OpticEdgeReading): number;

  /** Keeps what an emitted edge reached; the walk calls it once the edge's position is finished. */
  abstract reached(reading: OpticEdgeReading): void;

  /** Where the walk starts: the first member of its first direction. */
  start(): ConeNeighbourhoodCursor {
    return ConeNeighbourhoodCursor.startOf(this.walks[0]);
  }

  /**
   * A self-loop is in both indexes of its node. A walk that reads outgoing edges reads it once,
   * as an outgoing edge; a walk of incoming edges only reads it there.
   */
  protected readsSelfLoopHere(direction: ConeDirection, ends: EdgeEnds): boolean {
    return direction === 'out' || ends.from !== ends.to || !this.walks.includes('out');
  }
}
