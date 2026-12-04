import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import OwnershipFact from './OwnershipFact.ts';

/** The stable reasons for which local admission refuses a change (#819, #1200 ruling amendment 5). */
export const OWNERSHIP_CHANGE_REFUSALS = Object.freeze({
  /** The change removes a node or edge that bears an observed ownership fact. */
  OWNER_REMOVAL: 'owner-removal',
  /** The change removes an endpoint node of an edge that bears an observed ownership fact. */
  ENDPOINT_REMOVAL: 'endpoint-removal',
  /** The change clears or replaces a slot that holds an observed ownership fact. */
  OWNED_SLOT_CHANGE: 'owned-slot-change',
});

export type OwnershipChangeRefusalReason = (typeof OWNERSHIP_CHANGE_REFUSALS)[keyof typeof OWNERSHIP_CHANGE_REFUSALS];

const REASONS: ReadonlySet<string> = new Set(Object.values(OWNERSHIP_CHANGE_REFUSALS));

/**
 * Local admission refuses a change because it would invalidate an observed
 * position that bears ownership (#819). `protecting` is the fact that the
 * change would invalidate. Nothing is written.
 */
export default class OwnershipChangeRefusal {
  readonly reason: OwnershipChangeRefusalReason;
  readonly protecting: OwnershipFact;

  constructor(reason: OwnershipChangeRefusalReason, protecting: OwnershipFact) {
    if (!REASONS.has(reason) || !(protecting instanceof OwnershipFact)) {
      throw new GraphReferenceError('An ownership refusal needs a known reason and the protecting fact', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.reason = reason;
    this.protecting = protecting;
    Object.freeze(this);
  }
}
