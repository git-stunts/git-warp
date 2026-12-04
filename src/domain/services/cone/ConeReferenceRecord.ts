import ConeRecordError from '../../errors/ConeRecordError.ts';
import EdgeRecord from '../../graph/EdgeRecord.ts';
import NodeRecord from '../../graph/NodeRecord.ts';
import LiveSlotRegister from '../../graph/reference/LiveSlotRegister.ts';
import OwnershipFact, { type ReferenceOwner } from '../../graph/reference/OwnershipFact.ts';
import ReferenceState, { type OwnedReferenceEntry } from '../../graph/reference/ReferenceState.ts';
import { compareEventIds } from '../../utils/EventId.ts';
import { encodeEdgeKey } from '../KeyCodec.ts';
import ConeRecordKey from './ConeRecordKey.ts';

/** The parts of one reference record. */
export type ConeReferenceRecordParts = {
  /** The node or edge whose references the record holds. */
  readonly element: ReferenceOwner;
  readonly owned: readonly OwnedReferenceEntry[];
  readonly live: readonly LiveSlotRegister[];
};

/**
 * The graph references of one node or edge in a cone record trie (#819).
 *
 * - `owned` holds every ownership fact whose owner closure contains the
 *   element, with the incarnation dots it binds to. A node's record holds
 *   the facts the node owns and the facts of every edge that has the node as
 *   an endpoint; an edge's record holds the facts the edge owns. So a write
 *   that removes a node finds every fact that the removal would invalidate,
 *   its own and its incident edges', in the node's record alone.
 * - `live` holds the last-writer-wins live value of each slot the element
 *   owns.
 *
 * Facts are grow-only, so a fold only ever adds to a record. The record is a
 * projection of the materialized {@link ReferenceState}: {@link ConeReferenceRecord.of}
 * cuts one element's record out of a state, and {@link ConeReferenceRecord.state}
 * gives the state the record holds.
 */
export default class ConeReferenceRecord {
  readonly element: ReferenceOwner;
  readonly owned: readonly OwnedReferenceEntry[];
  readonly live: readonly LiveSlotRegister[];

  constructor(parts: ConeReferenceRecordParts) {
    requireParts(parts);
    const state = ReferenceState.from(parts);
    this.element = parts.element;
    this.owned = state.ownedEntries();
    this.live = state.liveRegisters();
    Object.freeze(this);
  }

  /** The record of an element no reference names. */
  static empty(element: ReferenceOwner): ConeReferenceRecord {
    return new ConeReferenceRecord({ element, owned: [], live: [] });
  }

  /** The record of `element` in `state`: the facts whose owner closure contains it, and the live values it owns. */
  static of(element: ReferenceOwner, state: ReferenceState): ConeReferenceRecord {
    return new ConeReferenceRecord({
      element,
      owned: state.ownedEntries().filter(({ fact }) => closureContains(fact, element)),
      live: state.liveRegisters().filter((register) => sameElement(register.owner, element)),
    });
  }

  /** The key of the record of `element`. */
  static keyOf(element: ReferenceOwner): ConeRecordKey {
    return element instanceof NodeRecord
      ? ConeRecordKey.forNodeReferences(element.id.toString())
      : ConeRecordKey.forEdgeReferences(encodeEdgeKey(element.from.toString(), element.to.toString(), element.typeId.toString()));
  }

  key(): ConeRecordKey {
    return ConeReferenceRecord.keyOf(this.element);
  }

  isEmpty(): boolean {
    return this.owned.length === 0 && this.live.length === 0;
  }

  /** A fresh reference state that holds this record's facts and live values. */
  state(): ReferenceState {
    return ReferenceState.from(this);
  }

  equals(other: ConeReferenceRecord | null): boolean {
    return other !== null
      && sameElement(other.element, this.element)
      && sameEntries(other.owned, this.owned)
      && sameRegisters(other.live, this.live);
  }
}

function requireParts(parts: ConeReferenceRecordParts): void {
  const checks = [parts.element instanceof NodeRecord || parts.element instanceof EdgeRecord, Array.isArray(parts.owned), Array.isArray(parts.live)];
  if (checks.includes(false)) {
    throw new ConeRecordError('A cone reference record needs a node or edge element, owned entries and live registers');
  }
  if (!parts.owned.every(({ fact }) => fact instanceof OwnershipFact && closureContains(fact, parts.element))) {
    throw new ConeRecordError('A cone reference record holds only facts whose owner closure contains its element');
  }
  if (!parts.live.every((register) => register instanceof LiveSlotRegister && sameElement(register.owner, parts.element))) {
    throw new ConeRecordError('A cone reference record holds only the live values of its own element');
  }
}

/** True when `element` is the fact's owner, or a node that is an endpoint of the fact's edge owner. */
function closureContains(fact: OwnershipFact, element: ReferenceOwner): boolean {
  if (fact.isOwnedBy(element)) {
    return true;
  }
  const { owner } = fact;
  return element instanceof NodeRecord && owner instanceof EdgeRecord && (owner.from.equals(element.id) || owner.to.equals(element.id));
}

function sameElement(left: ReferenceOwner, right: ReferenceOwner): boolean {
  if (left instanceof NodeRecord) {
    return right instanceof NodeRecord && left.equals(right);
  }
  return right instanceof EdgeRecord && left.equals(right);
}

function sameEntries(left: readonly OwnedReferenceEntry[], right: readonly OwnedReferenceEntry[]): boolean {
  return left.length === right.length && left.every((entry, index) => {
    const other = right[index];
    return other !== undefined && entry.fact.equals(other.fact)
      && entry.incarnation.length === other.incarnation.length
      && entry.incarnation.every((dot, position) => dot === other.incarnation[position]);
  });
}

function sameRegisters(left: readonly LiveSlotRegister[], right: readonly LiveSlotRegister[]): boolean {
  return left.length === right.length && left.every((register, index) => {
    const other = right[index];
    return other !== undefined && sameElement(register.owner, other.owner) && register.slot.equals(other.slot)
      && register.reference.equals(other.reference) && compareEventIds(register.eventId, other.eventId) === 0;
  });
}
