import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import LiveGraphReference from './LiveGraphReference.ts';
import type OwnedGraphReference from './OwnedGraphReference.ts';
import OwnershipFact from './OwnershipFact.ts';

const MIN_TARGETS = 2;

/**
 * An ambiguous reference slot (#819, #1200 ruling M2): ownership facts with
 * two or more different targets occupy one owner position and slot key. All
 * of them survive, so a singular read of the slot gets this obstruction
 * listing every candidate fact; it never picks a winner. `targets()` is the
 * read-side deduplication of identical targets; the facts stay separate.
 * A live reference that the owned facts shadow is disclosed too.
 */
export default class ReferenceSlotPlurality {
  readonly candidates: readonly OwnershipFact[];
  readonly shadowedLive: LiveGraphReference | null;

  constructor(candidates: readonly OwnershipFact[], shadowedLive: LiveGraphReference | null = null) {
    this.candidates = Object.freeze(requireCandidates(candidates));
    this.shadowedLive = requireShadowed(shadowedLive);
    Object.freeze(this);
  }

  /** The distinct owned targets, in candidate order. */
  targets(): readonly OwnedGraphReference[] {
    return Object.freeze(distinctTargets(this.candidates));
  }
}

function distinctTargets(facts: readonly OwnershipFact[]): OwnedGraphReference[] {
  const targets: OwnedGraphReference[] = [];
  for (const fact of facts) {
    if (!targets.some((target) => target.equals(fact.reference))) {
      targets.push(fact.reference);
    }
  }
  return targets;
}

/** The candidates when they are ownership facts; otherwise none. */
function factsOf(candidates: readonly OwnershipFact[]): OwnershipFact[] {
  return Array.isArray(candidates) && candidates.every((candidate) => candidate instanceof OwnershipFact) ? [...candidates] : [];
}

function requireCandidates(candidates: readonly OwnershipFact[]): OwnershipFact[] {
  const facts = factsOf(candidates);
  const [first] = facts;
  if (first === undefined || !facts.every((fact) => fact.sharesSlot(first))) {
    throw new GraphReferenceError('A slot plurality needs ownership facts in one slot', 'E_GRAPH_REFERENCE_INVALID');
  }
  if (distinctTargets(facts).length < MIN_TARGETS) {
    throw new GraphReferenceError('A slot plurality needs at least two different targets', 'E_GRAPH_REFERENCE_INVALID');
  }
  return facts;
}

function requireShadowed(shadowed: LiveGraphReference | null): LiveGraphReference | null {
  if (shadowed !== null && !(shadowed instanceof LiveGraphReference)) {
    throw new GraphReferenceError('A shadowed slot value must be a live graph reference', 'E_GRAPH_REFERENCE_INVALID');
  }
  return shadowed;
}
