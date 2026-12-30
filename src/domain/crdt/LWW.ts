import { compareEventIds, EventId } from '../utils/EventId.ts';
import LegacyEventId from '../utils/LegacyEventId.ts';
import CrdtError from '../errors/CrdtError.ts';
import { comparePreviousEvents, optionalPreviousEvents } from '../utils/previousEvents.ts';

/**
 * @fileoverview LWW Register - Last-Write-Wins with Total Ordering
 *
 * An LWW (Last-Write-Wins) register is a CRDT that resolves concurrent writes
 * by keeping the write with the "greatest" timestamp. This implementation uses
 * EventId as the timestamp, providing a deterministic total order.
 *
 * ## Total Ordering Guarantee
 *
 * Unlike wall-clock timestamps which can have ties, EventId provides a **total
 * order** - for any two distinct EventIds, one is definitively greater than
 * the other. This eliminates non-determinism in conflict resolution.
 *
 * The EventId comparison order is:
 *
 * 1. **Lamport timestamp** (numeric, ascending)
 *    Higher Lamport = later in causal order or concurrent with higher clock
 *
 * 2. **writerId** (string, lexicographic)
 *    Tie-breaker when Lamport timestamps match
 *
 * 3. **patchSha** (hex string, lexicographic)
 *    Tie-breaker for same writer, same Lamport (different patches)
 *
 * 4. **opIndex** (numeric, ascending)
 *    Tie-breaker for multiple operations within the same patch
 *
 * This four-level comparison ensures:
 * - Causally-later writes generally win (via Lamport)
 * - Concurrent writes have deterministic winners (via writerId)
 * - All replicas agree on the winner without coordination
 *
 * ## Deterministic Tie-Break Behavior
 *
 * When EventIds are exactly equal (same lamport, writerId, patchSha, opIndex),
 * both registers hold the same operation of the same patch, so their values are
 * identical. Their previous-version links (#1334) can differ: a checkpoint or a
 * peer that does not know the link drops it. The register with a link then
 * wins, and `comparePreviousEvents` orders two different links. When the links
 * are equal too, lwwMax returns the first argument.
 *
 * ## Why Lamport First?
 *
 * Lamport timestamps respect causality: if operation A happens-before B, then
 * A's Lamport < B's Lamport. By sorting Lamport first:
 *
 * - Sequential writes are ordered correctly
 * - "Later" concurrent writes tend to win (higher local clock)
 * - The system exhibits intuitive "last write wins" behavior
 *
 * However, Lamport timestamps alone don't provide total order (concurrent
 * operations can have the same Lamport), hence the additional tie-breakers.
 *
 * ## Semilattice Properties
 *
 * lwwMax forms a join-semilattice over LWW registers:
 * - **Commutative**: lwwMax(a, b) === lwwMax(b, a)
 * - **Associative**: lwwMax(lwwMax(a, b), c) === lwwMax(a, lwwMax(b, c))
 * - **Idempotent**: lwwMax(a, a) === a
 *
 * These properties ensure conflict-free merging regardless of operation order.
 *
 * @module crdt/LWW
 */

/**
 * LWW Register — stores value with EventId for conflict resolution.
 */
export class LWWRegister<T> {
  readonly eventId: EventId | LegacyEventId;
  readonly value: T;
  readonly cleared: boolean;
  /**
   * The previous-version link of the write (#1334). Only `set` and `withValue`
   * give it a value, on a register that they construct and have not returned yet.
   */
  #previous: readonly EventId[] | undefined = undefined;

  /**
   * The events of the versions that the basis of this write held (#1334). An empty
   * array is a first write. `undefined` is a write that recorded no link (an
   * old patch, a clear, or a register that a checkpoint restored): the earlier
   * versions are then found by replay, and the absence proves nothing.
   */
  get previous(): readonly EventId[] | undefined {
    return this.#previous;
  }

  /**
   * Creates an LWW register.
   */
  constructor(eventId: EventId | LegacyEventId, value: T, cleared = false) {
    if (!(eventId instanceof EventId) && !(eventId instanceof LegacyEventId)) {
      throw new CrdtError('LWW register requires an admitted EventId');
    }
    this.eventId = eventId;
    this.value = value;
    this.cleared = cleared;
    Object.freeze(this);
  }

  /**
   * Creates an LWW register with the given EventId and value. `previous` is
   * the previous-version link of the write; omit it for a write without one.
   */
  static set<V>(eventId: EventId | LegacyEventId, value: V, previous?: readonly EventId[]): LWWRegister<V> {
    const register = new LWWRegister(eventId, value, false);
    register.#previous = optionalPreviousEvents(previous);
    return register;
  }

  /** This register with another value: the same event, cleared mark and previous-version link. */
  withValue<V>(value: V): LWWRegister<V> {
    const register = new LWWRegister(this.eventId, value, this.cleared);
    register.#previous = this.#previous;
    return register;
  }

  /**
   * Creates a cleared LWW register tombstone with the given EventId. `previous`
   * is the previous-version link of the clear; omit it for a clear without one.
   */
  static clear<V = null>(eventId: EventId | LegacyEventId, previous?: readonly EventId[]): LWWRegister<V | null> {
    const register = new LWWRegister<V | null>(eventId, null, true);
    register.#previous = optionalPreviousEvents(previous);
    return register;
  }

  /**
   * Returns the LWW register with the greater EventId.
   * This is the join operation for LWW registers.
   *
   * On exactly equal EventIds the greater previous-version link wins, so the
   * linked form of an event wins over the form without a link in either order.
   *
   * @returns Register with greater EventId, or null if both null/undefined
   */
  static max<V>(a: LWWRegister<V>, b: LWWRegister<V> | null | undefined): LWWRegister<V>;
  static max<V>(a: LWWRegister<V> | null | undefined, b: LWWRegister<V>): LWWRegister<V>;
  static max<V>(a: LWWRegister<V> | null | undefined, b: LWWRegister<V> | null | undefined): LWWRegister<V> | null;
  static max<V>(a: LWWRegister<V> | null | undefined, b: LWWRegister<V> | null | undefined): LWWRegister<V> | null {
    const resolvedA = _lwwCoalesce(a);
    const resolvedB = _lwwCoalesce(b);

    if (resolvedA === null) {
      return resolvedB;
    }
    if (resolvedB === null) {
      return resolvedA;
    }

    // Compare EventIds - return the one with greater EventId
    const cmp = compareEventIds(resolvedA.eventId, resolvedB.eventId);
    const order = cmp === 0 ? comparePreviousEvents(resolvedA.previous, resolvedB.previous) : cmp;
    return order >= 0 ? resolvedA : resolvedB;
  }

  /**
   * Extracts just the value from an LWW register, or undefined when absent or cleared.
   */
  static value<V>(reg: LWWRegister<V> | null | undefined): V | undefined {
    return reg === null || reg === undefined || reg.cleared ? undefined : reg.value;
  }
}

/**
 * Normalizes a nullable/undefined register to either a valid register or null.
 */
function _lwwCoalesce<T>(reg: LWWRegister<T> | null | undefined): LWWRegister<T> | null {
  return reg !== null && reg !== undefined ? reg : null;
}

// ── Backward-compat re-exports ────────────────────────────────────────
// Free-function aliases that delegate to static methods.

/** @deprecated Use {@link LWWRegister.set} */
export function lwwSet<T>(eventId: EventId | LegacyEventId, value: T): LWWRegister<T> {
  return LWWRegister.set(eventId, value);
}

/** @deprecated Use {@link LWWRegister.max} */
export function lwwMax<T>(a: LWWRegister<T>, b: LWWRegister<T> | null | undefined): LWWRegister<T>;
export function lwwMax<T>(a: LWWRegister<T> | null | undefined, b: LWWRegister<T>): LWWRegister<T>;
export function lwwMax<T>(a: LWWRegister<T> | null | undefined, b: LWWRegister<T> | null | undefined): LWWRegister<T> | null;
export function lwwMax<T>(a: LWWRegister<T> | null | undefined, b: LWWRegister<T> | null | undefined): LWWRegister<T> | null {
  return LWWRegister.max(a, b);
}

/** @deprecated Use {@link LWWRegister.value} */
export function lwwValue<T>(reg: LWWRegister<T> | null | undefined): T | undefined {
  return LWWRegister.value(reg);
}
