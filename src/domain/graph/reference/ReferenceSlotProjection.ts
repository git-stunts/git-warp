import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import EmptyReferenceSlot from './EmptyReferenceSlot.ts';
import LiveGraphReference from './LiveGraphReference.ts';
import LiveSlotOccupant from './LiveSlotOccupant.ts';
import OwnedSlotOccupant from './OwnedSlotOccupant.ts';
import type OwnershipFact from './OwnershipFact.ts';
import ReferenceSlotPlurality from './ReferenceSlotPlurality.ts';

/** What a singular read of one reference slot gets. */
export type ReferenceSlotReading = EmptyReferenceSlot | LiveSlotOccupant | OwnedSlotOccupant | ReferenceSlotPlurality;

/** The occupants of one slot at one causal cut. */
export type ReferenceSlotContents = {
  /** Every ownership fact in the slot. */
  readonly facts: readonly OwnershipFact[];
  /** The slot's last-writer-wins live value, or null. */
  readonly live: LiveGraphReference | null;
};

/**
 * The slot projection of the #1200 ruling, table M2. It reads ownership
 * facts and the live value of one slot and never picks a winner among
 * different owned targets:
 *
 * - owned X and owned Y: {@link ReferenceSlotPlurality};
 * - owned X twice: one {@link OwnedSlotOccupant}; both facts kept;
 * - owned X and live Y: the owned occupant, with the live value disclosed;
 * - live only: the live value, which the existing LWW policy chose.
 *
 * Two owned facts name the same target only when their references are equal.
 */
export default class ReferenceSlotProjection {
  static read(contents: ReferenceSlotContents): ReferenceSlotReading {
    const live = requireLive(contents.live);
    const [first, ...rest] = contents.facts;
    if (first === undefined) {
      return live === null ? EmptyReferenceSlot.INSTANCE : new LiveSlotOccupant(live);
    }
    const oneTarget = rest.every((fact) => fact.reference.equals(first.reference));
    return oneTarget ? new OwnedSlotOccupant(contents.facts, live) : new ReferenceSlotPlurality(contents.facts, live);
  }
}

function requireLive(live: LiveGraphReference | null): LiveGraphReference | null {
  if (live !== null && !(live instanceof LiveGraphReference)) {
    throw new GraphReferenceError('A slot live value must be a live graph reference or null', 'E_GRAPH_REFERENCE_INVALID');
  }
  return live;
}
