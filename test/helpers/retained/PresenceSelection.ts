import type ConeEdgeRecord from '../../../src/domain/services/cone/ConeEdgeRecord.ts';
import type ConeNodeRecord from '../../../src/domain/services/cone/ConeNodeRecord.ts';
import type PresenceReadCost from './PresenceReadCost.ts';

/** The visible owners that one presence index selects, in key order, with what the read cost. */
export default class PresenceSelection {
  readonly records: readonly (ConeNodeRecord | ConeEdgeRecord)[];
  /** The node id or edge key of each record. */
  readonly owners: readonly string[];
  readonly cost: PresenceReadCost;

  constructor(records: ReadonlyMap<string, ConeNodeRecord | ConeEdgeRecord>, cost: PresenceReadCost) {
    const sorted = [...records].sort(([left], [right]) => (left < right ? -1 : 1));
    this.owners = Object.freeze(sorted.map(([owner]) => owner));
    this.records = Object.freeze(sorted.map(([, record]) => record));
    this.cost = cost;
    Object.freeze(this);
  }
}
