import type { ConeDotSet } from '../ConeRecordKey.ts';
import DotObservationTarget from './DotObservationTarget.ts';

const BOTH_SETS: readonly ConeDotSet[] = Object.freeze(['edge', 'node']);

/** Target of an observation whose dot must have a historical owner in one OR-Set. */
export default class SetDotObservationTarget extends DotObservationTarget {
  readonly kind = 'set';
  readonly set: ConeDotSet;

  constructor(set: ConeDotSet) {
    super();
    this.set = DotObservationTarget.requireDotSet(set);
    Object.freeze(this);
  }

  key(): string {
    return `set:${this.set}`;
  }

  /** Both OR-Sets: the other one shows whether the dot is in the wrong OR-Set. */
  pageSets(): readonly ConeDotSet[] {
    return BOTH_SETS;
  }

  /** The OR-Set that is not the target: an owner there is a wrong-or-set finding. */
  otherSet(): ConeDotSet {
    return this.set === 'node' ? 'edge' : 'node';
  }
}
