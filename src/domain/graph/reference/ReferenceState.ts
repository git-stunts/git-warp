import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type AttachmentKey from '../AttachmentKey.ts';
import NodeRecord from '../NodeRecord.ts';
import LiveSlotRegister from './LiveSlotRegister.ts';
import OwnershipFact, { type ReferenceOwner } from './OwnershipFact.ts';
import OwnershipFactSet from './OwnershipFactSet.ts';
import type ReferenceAttachmentId from './ReferenceAttachmentId.ts';
import ReferenceSlotProjection, { type ReferenceSlotReading } from './ReferenceSlotProjection.ts';

const KEY_SEPARATOR = '\x00';

/** One ownership fact and the owner membership dots that identify the owner incarnation it binds to. */
export type OwnedReferenceEntry = {
  readonly fact: OwnershipFact;
  /** Encoded dots: the owner closure dots the attach observed, then the dots it asserted. */
  readonly incarnation: readonly string[];
};

/** The parts a checkpoint reader restores a reference state from. */
export type ReferenceStateParts = {
  readonly owned: readonly OwnedReferenceEntry[];
  readonly live: readonly LiveSlotRegister[];
};

/**
 * The graph references of one materialized state (#819, #1200 ruling):
 *
 * - ownership facts: a grow-only relation ({@link OwnershipFactSet}). No
 *   removal, clear, replace, reclamation, compaction or join order removes a
 *   fact. Each fact keeps the owner incarnation it was admitted against, so a
 *   reused identifier never takes over a fact;
 * - live values: one last-writer-wins register per slot, ordered by event id.
 *
 * The state is a mutable entity, like the rest of the materialized state:
 * the reducer admits into it in place, and {@link ReferenceState.clone} and
 * {@link ReferenceState.join} give independent copies.
 */
export default class ReferenceState {
  #facts: OwnershipFactSet;
  readonly #incarnations: Map<string, readonly string[]>;
  readonly #live: Map<string, LiveSlotRegister>;

  private constructor(facts: OwnershipFactSet, incarnations: Map<string, readonly string[]>, live: Map<string, LiveSlotRegister>) {
    this.#facts = facts;
    this.#incarnations = incarnations;
    this.#live = live;
  }

  /** A state with no reference. */
  static empty(): ReferenceState {
    return new ReferenceState(OwnershipFactSet.unbound(), new Map(), new Map());
  }

  /** A state restored from checkpoint parts. */
  static from(parts: ReferenceStateParts): ReferenceState {
    const state = ReferenceState.empty();
    for (const entry of parts.owned) {
      state.admitOwned(entry.fact, entry.incarnation);
    }
    for (const register of parts.live) {
      state.writeLive(register);
    }
    return state;
  }

  /** True when the state holds no fact and no live value. */
  get isEmpty(): boolean {
    return this.#facts.size === 0 && this.#live.size === 0;
  }

  /** Every ownership fact. */
  facts(): OwnershipFactSet {
    return this.#facts;
  }

  /** What a singular read of `slot` on `owner` gets; it never picks a winner among different owned targets. */
  slot(owner: ReferenceOwner, slot: AttachmentKey): ReferenceSlotReading {
    const live = this.#live.get(slotKey(owner, slot));
    return ReferenceSlotProjection.read({ facts: this.#facts.inSlot(owner, slot), live: live?.reference ?? null });
  }

  /** The encoded owner dots that identify the incarnation a fact binds to; empty for an attachment that is not admitted. */
  incarnation(attachment: ReferenceAttachmentId): readonly string[] {
    return this.#incarnations.get(attachment.toString()) ?? Object.freeze([]);
  }

  /** True when the fact with this attachment identity is already admitted. */
  hasFact(attachment: ReferenceAttachmentId): boolean {
    return this.#incarnations.has(attachment.toString());
  }

  /** Every fact with its incarnation, ordered by attachment identity, for checkpoints. */
  ownedEntries(): readonly OwnedReferenceEntry[] {
    return Object.freeze(this.#facts.facts().map((fact) => Object.freeze({ fact, incarnation: this.incarnation(fact.attachment) })));
  }

  /** Every live register, ordered by slot key, for checkpoints. */
  liveRegisters(): readonly LiveSlotRegister[] {
    return Object.freeze([...this.#live.entries()].sort(([left], [right]) => compareStrings(left, right)).map(([, register]) => register));
  }

  /** Admits one ownership fact; admitting a known fact again changes nothing. */
  admitOwned(fact: OwnershipFact, incarnation: readonly string[]): void {
    if (!(fact instanceof OwnershipFact) || !Array.isArray(incarnation) || !incarnation.every((dot) => typeof dot === 'string')) {
      throw new GraphReferenceError('An owned reference entry needs a fact and its incarnation dots', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.#facts = this.#facts.with(fact);
    const key = fact.attachment.toString();
    if (!this.#incarnations.has(key)) {
      this.#incarnations.set(key, Object.freeze([...incarnation]));
    }
  }

  /** The register that would hold the slot after writing `register`; reads only. */
  liveWinner(register: LiveSlotRegister): LiveSlotRegister {
    if (!(register instanceof LiveSlotRegister)) {
      throw new GraphReferenceError('A live slot write needs a live slot register', 'E_GRAPH_REFERENCE_INVALID');
    }
    const current = this.#live.get(slotKey(register.owner, register.slot));
    return current === undefined ? register : current.winner(register);
  }

  /** Writes one live value under last-writer-wins. */
  writeLive(register: LiveSlotRegister): void {
    this.#live.set(slotKey(register.owner, register.slot), this.liveWinner(register));
  }

  /** The join of this state and `other`: the union of facts, and LWW per live slot. Pure. */
  join(other: ReferenceState): ReferenceState {
    const joined = this.clone();
    for (const entry of other.ownedEntries()) {
      joined.admitOwned(entry.fact, entry.incarnation);
    }
    for (const register of other.#live.values()) {
      joined.writeLive(register);
    }
    return joined;
  }

  /** An independent copy. */
  clone(): ReferenceState {
    return new ReferenceState(this.#facts, new Map(this.#incarnations), new Map(this.#live));
  }
}

/** The key of one slot of one owner; node and edge owners never share a key. */
function slotKey(owner: ReferenceOwner, slot: AttachmentKey): string {
  const kind = owner instanceof NodeRecord ? 'node' : 'edge';
  return [kind, owner.id.toString(), slot.toString()].join(KEY_SEPARATOR);
}
