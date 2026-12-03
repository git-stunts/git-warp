import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import OwnershipFact from './OwnershipFact.ts';

/**
 * An ambiguous reference slot (#819, #1200 ruling): two or more ownership
 * facts with different targets occupy one owner position and slot key. All of
 * them survive, so a singular read of the slot gets this obstruction listing
 * the candidates; it never picks a winner. Candidates with identical targets
 * may be deduplicated by a read before it builds this value.
 */
export default class ReferenceSlotPlurality {
  readonly candidates: readonly OwnershipFact[];

  constructor(candidates: readonly OwnershipFact[]) {
    this.candidates = Object.freeze(requireCandidates(candidates));
    Object.freeze(this);
  }
}

const MIN_CANDIDATES = 2;

/** The candidates when they are ownership facts; otherwise none. */
function factsOf(candidates: readonly OwnershipFact[]): OwnershipFact[] {
  return Array.isArray(candidates) && candidates.every((candidate) => candidate instanceof OwnershipFact) ? [...candidates] : [];
}

function haveDistinctTargets(facts: readonly OwnershipFact[]): boolean {
  return facts.every((fact, index) => facts.slice(index + 1).every((other) => !other.reference.equals(fact.reference)));
}

function requireCandidates(candidates: readonly OwnershipFact[]): OwnershipFact[] {
  const facts = factsOf(candidates);
  const [first] = facts;
  const oneSlot = first !== undefined && facts.length >= MIN_CANDIDATES && facts.every((fact) => fact.sharesSlot(first));
  if (!oneSlot) {
    throw new GraphReferenceError('A slot plurality needs at least two ownership facts in one slot', 'E_GRAPH_REFERENCE_INVALID');
  }
  if (!haveDistinctTargets(facts)) {
    throw new GraphReferenceError('Slot plurality candidates must have different targets', 'E_GRAPH_REFERENCE_INVALID');
  }
  return facts;
}
