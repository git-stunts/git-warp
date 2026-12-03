import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import type ManifestCommitment from '../../retained/ManifestCommitment.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type AttachmentKey from '../AttachmentKey.ts';
import GraphIdentity from './GraphIdentity.ts';
import OwnershipFact, { type ReferenceOwner } from './OwnershipFact.ts';

/**
 * The ownership facts of one parent graph (#819, #1200 ruling S1): a grow-only
 * relation keyed by attachment identity.
 *
 * It has no removal operation. Joining two sets is their union, so join is
 * commutative, associative and idempotent, and no join order loses a fact.
 * The owner, slot and manifest views are projections of the same facts.
 * Two different facts under one attachment identity are corrupt input and
 * are refused.
 *
 * A materialized state does not know its graph name before it holds a fact,
 * so it starts from {@link OwnershipFactSet.unbound}: an empty relation whose
 * parent is null. The first fact, or the first bound relation joined in,
 * binds the parent.
 */
export default class OwnershipFactSet {
  static readonly #UNBOUND: OwnershipFactSet = new OwnershipFactSet(null, new Map());

  readonly parent: GraphIdentity | null;
  readonly #facts: ReadonlyMap<string, OwnershipFact>;

  private constructor(parent: GraphIdentity | null, facts: ReadonlyMap<string, OwnershipFact>) {
    this.parent = parent;
    this.#facts = facts;
    Object.freeze(this);
  }

  /** The empty relation of `parent`. */
  static empty(parent: GraphIdentity): OwnershipFactSet {
    if (!(parent instanceof GraphIdentity)) {
      throw new GraphReferenceError('An ownership fact set needs its parent graph identity', 'E_GRAPH_REFERENCE_INVALID');
    }
    return new OwnershipFactSet(parent, new Map());
  }

  /** The empty relation of a state that holds no fact yet; its first fact binds the parent. */
  static unbound(): OwnershipFactSet {
    return OwnershipFactSet.#UNBOUND;
  }

  /** This relation with `fact` added; adding a fact that is already present changes nothing. */
  with(fact: OwnershipFact): OwnershipFactSet {
    const facts = new Map(this.#facts);
    const parent = admitInto(facts, this.parent, fact);
    return new OwnershipFactSet(parent, facts);
  }

  /** The union of this relation and `other`. */
  join(other: OwnershipFactSet): OwnershipFactSet {
    if (!sameParent(this.parent, other.parent)) {
      throw new GraphReferenceError('Only ownership facts of one parent graph join', 'E_GRAPH_REFERENCE_INVALID');
    }
    const facts = new Map(this.#facts);
    let parent = this.parent ?? other.parent;
    for (const fact of other.#facts.values()) {
      parent = admitInto(facts, parent, fact);
    }
    return new OwnershipFactSet(parent, facts);
  }

  /** Every fact, ordered by attachment identity. */
  facts(): readonly OwnershipFact[] {
    return Object.freeze([...this.#facts.entries()].sort(([left], [right]) => compareStrings(left, right)).map(([, fact]) => fact));
  }

  /** The facts that `owner` bears, in any slot. */
  ownedBy(owner: ReferenceOwner): readonly OwnershipFact[] {
    return Object.freeze(this.facts().filter((fact) => fact.isOwnedBy(owner)));
  }

  /** The facts in one slot of `owner`. */
  inSlot(owner: ReferenceOwner, slot: AttachmentKey): readonly OwnershipFact[] {
    return Object.freeze(this.ownedBy(owner).filter((fact) => fact.slot.equals(slot)));
  }

  /** The distinct manifest commitments that the facts retain, in code-unit order. */
  commitments(): readonly ManifestCommitment[] {
    const byDigest = new Map(this.facts().map((fact) => [fact.commitment.toString(), fact.commitment]));
    return Object.freeze([...byDigest.entries()].sort(([left], [right]) => compareStrings(left, right)).map(([, commitment]) => commitment));
  }

  get size(): number {
    return this.#facts.size;
  }
}

/** True when the two parents can share a relation: either is unbound, or they are equal. */
function sameParent(left: GraphIdentity | null, right: GraphIdentity | null): boolean {
  return left === null || right === null || left.equals(right);
}

/** Adds `fact` to `facts` and returns the parent that the relation has afterwards. */
function admitInto(facts: Map<string, OwnershipFact>, parent: GraphIdentity | null, fact: OwnershipFact): GraphIdentity {
  if (!(fact instanceof OwnershipFact) || !sameParent(parent, fact.parent)) {
    throw new GraphReferenceError('An ownership fact set holds facts of its own parent graph', 'E_GRAPH_REFERENCE_INVALID');
  }
  const key = fact.attachment.toString();
  const known = facts.get(key);
  if (known !== undefined && !known.equals(fact)) {
    throw new GraphReferenceError('Two different ownership facts share one attachment identity', 'E_GRAPH_REFERENCE_INVALID', {
      context: { attachment: key },
    });
  }
  facts.set(key, fact);
  return fact.parent;
}
