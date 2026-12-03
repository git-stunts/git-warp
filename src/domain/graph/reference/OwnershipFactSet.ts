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
 */
export default class OwnershipFactSet {
  readonly parent: GraphIdentity;
  readonly #facts: ReadonlyMap<string, OwnershipFact>;

  private constructor(parent: GraphIdentity, facts: ReadonlyMap<string, OwnershipFact>) {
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

  /** This relation with `fact` added; adding a fact that is already present changes nothing. */
  with(fact: OwnershipFact): OwnershipFactSet {
    const facts = new Map(this.#facts);
    this.#admitInto(facts, fact);
    return new OwnershipFactSet(this.parent, facts);
  }

  /** The union of this relation and `other`. */
  join(other: OwnershipFactSet): OwnershipFactSet {
    if (!other.parent.equals(this.parent)) {
      throw new GraphReferenceError('Only ownership facts of one parent graph join', 'E_GRAPH_REFERENCE_INVALID');
    }
    const facts = new Map(this.#facts);
    for (const fact of other.#facts.values()) {
      this.#admitInto(facts, fact);
    }
    return new OwnershipFactSet(this.parent, facts);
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

  #admitInto(facts: Map<string, OwnershipFact>, fact: OwnershipFact): void {
    if (!(fact instanceof OwnershipFact) || !fact.parent.equals(this.parent)) {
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
  }
}
