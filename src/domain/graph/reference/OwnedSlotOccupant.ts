import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import LiveGraphReference from './LiveGraphReference.ts';
import type OwnedGraphReference from './OwnedGraphReference.ts';
import OwnershipFact from './OwnershipFact.ts';

/**
 * A slot whose owned facts all name one target (#819, #1200 ruling M2). The
 * read deduplicates them into one reference, and keeps every fact. A live
 * reference that the ownership shadows is disclosed, not dropped.
 */
export default class OwnedSlotOccupant {
  readonly reference: OwnedGraphReference;
  readonly facts: readonly OwnershipFact[];
  readonly shadowedLive: LiveGraphReference | null;

  constructor(facts: readonly OwnershipFact[], shadowedLive: LiveGraphReference | null) {
    const first = requireOneTarget(facts);
    if (shadowedLive !== null && !(shadowedLive instanceof LiveGraphReference)) {
      throw new GraphReferenceError('A shadowed slot value must be a live graph reference', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.reference = first.reference;
    this.facts = Object.freeze([...facts]);
    this.shadowedLive = shadowedLive;
    Object.freeze(this);
  }
}

/** The first fact, when every fact is in its slot with its target. */
function requireOneTarget(facts: readonly OwnershipFact[]): OwnershipFact {
  const valid = Array.isArray(facts) && facts.every((fact) => fact instanceof OwnershipFact);
  const [first] = valid ? facts : [];
  if (first === undefined || !facts.every((fact) => fact.sharesSlot(first) && fact.reference.equals(first.reference))) {
    throw new GraphReferenceError('An owned slot occupant needs facts of one slot with one target', 'E_GRAPH_REFERENCE_INVALID');
  }
  return first;
}
