import OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import type { Plurality } from '../../api/PluralityRuntime.ts';
import type { ConeDirection } from '../cone/ConeRecordKey.ts';
import NeighbourhoodRule, { type EdgeEnds } from './NeighbourhoodRule.ts';

const NOTHING_RETAINED = 0;
const WALKS: readonly [ConeDirection, ...ConeDirection[]] = ['out', 'in'];

/**
 * The rule of an edges-around read (#1052, decision D1): outgoing edges and then incoming ones,
 * each present edge once (a self-loop as an outgoing edge), with no depth, and nothing kept
 * between pages but the cursor.
 */
export default class EdgesAroundRule extends NeighbourhoodRule {
  static readonly INSTANCE: EdgesAroundRule = new EdgesAroundRule();

  readonly walks: readonly [ConeDirection, ...ConeDirection[]] = Object.freeze(WALKS);

  private constructor() {
    super();
    Object.freeze(this);
  }

  reads(direction: ConeDirection, ends: EdgeEnds): boolean {
    return this.readsSelfLoopHere(direction, ends);
  }

  reading(ends: EdgeEnds, plurality: readonly Plurality[]): OpticEdgeReading {
    return new OpticEdgeReading({ ...ends, present: true, plurality });
  }

  retains(): number {
    return NOTHING_RETAINED;
  }

  reached(): void {
    // An edges-around read keeps nothing an edge reached.
  }
}
