import ConeRecordError from '../../../errors/ConeRecordError.ts';
import type { ConeDotSet } from '../ConeRecordKey.ts';

/** Construction fields of a dot observation target: the stored form of each kind. */
export type DotObservationTargetFields =
  | Readonly<{ readonly kind: 'set'; readonly set: ConeDotSet }>
  | Readonly<{ readonly kind: 'owner-closure'; readonly sets: readonly ConeDotSet[] }>;

/**
 * The OR-Set, or the OR-Sets, where an observed dot must have a historical
 * owner (#1481). The kind is the subclass: `SetDotObservationTarget` or
 * `OwnerClosureDotObservationTarget`. Each subclass freezes its targets.
 */
export default abstract class DotObservationTarget {
  /** The one canonical text of the target. It orders claims and is part of their identity. */
  abstract key(): string;

  /** The OR-Sets whose dot pages a verification of the target reads. */
  abstract pageSets(): readonly ConeDotSet[];

  /** Returns `value` when it names an OR-Set that holds dots. */
  protected static requireDotSet(value: ConeDotSet): ConeDotSet {
    if (value !== 'node' && value !== 'edge') {
      throw new ConeRecordError('A dot observation target needs the OR-Set node or edge', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    return value;
  }
}
