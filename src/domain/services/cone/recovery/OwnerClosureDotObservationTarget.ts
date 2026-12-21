import ConeRecordError from '../../../errors/ConeRecordError.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import type { ConeDotSet } from '../ConeRecordKey.ts';
import DotObservationTarget from './DotObservationTarget.ts';

/** Target of an observation whose dot must have a historical owner in one or more of its OR-Sets. */
export default class OwnerClosureDotObservationTarget extends DotObservationTarget {
  readonly kind = 'owner-closure';
  /** The OR-Sets of the closure, distinct and in canonical order. */
  readonly sets: readonly ConeDotSet[];

  constructor(sets: readonly ConeDotSet[]) {
    super();
    if (!Array.isArray(sets) || sets.length === 0) {
      throw corrupt('An owner-closure target needs one or more OR-Sets');
    }
    const distinct = new Set(sets.map((set) => DotObservationTarget.requireDotSet(set)));
    if (distinct.size !== sets.length) {
      throw corrupt('An owner-closure target cannot name an OR-Set twice');
    }
    this.sets = Object.freeze([...distinct].sort(compareStrings));
    Object.freeze(this);
  }

  key(): string {
    return `closure:${this.sets.join(',')}`;
  }

  pageSets(): readonly ConeDotSet[] {
    return this.sets;
  }
}

function corrupt(message: string): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT' });
}
