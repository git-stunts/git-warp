import { Dot } from '../crdt/Dot.ts';
import WarpError from '../errors/WarpError.ts';
import { EventId } from '../utils/EventId.ts';
import LegacyEventId from '../utils/LegacyEventId.ts';
import NodeLiveDots from './NodeLiveDots.ts';

/**
 * One node's lifecycle records at a checkpoint, with the EventId of every
 * property register of the node that is not stale there.
 *
 * `birth`, `clear` and `pendingRemoves` are the node's entries in
 * `nodeBirthEvent`, `nodeClearEvent` and the reserved empty removal slot. A stale
 * register is left out: a later write that beats it is compared on its own,
 * and a later write it beats is stale too, so it never decides a read.
 * Registers are kept whether or not the node is live, because a later add
 * can make a later-ordered register visible again.
 *
 * `tombstonedDots` lists, in ascending order, the tombstoned dots that the
 * node's entry holds. A reducer session keeps a remove that came before the
 * add it observed by reserving the dot under the named node (#1119), so the
 * add can still arrive as checkpoint tail; a bounded read of the node checks
 * a tail add's dot against this list. The list lives with the node, so it
 * grows with the node's own removes, not with the graph's.
 *
 * `liveDots` holds the dots that keep the node live, and none for an absent
 * node (#1648). It is null in a record of an earlier schema, which means
 * "not known" and never "no live dots".
 */
export class NodeLifecycleRecord {
  readonly nodeId: string;
  readonly birth: EventId | null;
  readonly clear: EventId | null;
  readonly pendingRemoves: readonly EventId[];
  readonly tombstonedDots: readonly string[];
  readonly liveDots: NodeLiveDots | null;
  /** Property key to register EventId, in ascending key order. */
  readonly #registers: ReadonlyMap<string, EventId | LegacyEventId>;
  readonly #clearedRegisters: ReadonlySet<string>;

  constructor(fields: {
    readonly nodeId: string;
    readonly birth: EventId | null;
    readonly clear: EventId | null;
    readonly pendingRemoves: readonly EventId[];
    readonly registers: readonly (readonly [string, EventId | LegacyEventId])[];
    readonly clearedRegisters?: readonly string[];
    readonly tombstonedDots: readonly string[];
    readonly liveDots: NodeLiveDots | null;
  }) {
    requireNodeId(fields.nodeId);
    this.nodeId = fields.nodeId;
    this.birth = requireOptionalEvent(fields.birth, 'birth');
    this.clear = requireOptionalEvent(fields.clear, 'clear');
    this.pendingRemoves = requirePendingRemoves(fields.pendingRemoves);
    this.#registers = requireRegisters(fields.registers);
    this.#clearedRegisters = requireClearedRegisters(fields.clearedRegisters ?? [], this.#registers);
    this.tombstonedDots = requireTombstonedDots(fields.tombstonedDots);
    this.liveDots = requireLiveDots(fields.liveDots, this.tombstonedDots);
    Object.freeze(this);
  }

  /** Detached enumeration snapshot; callers cannot mutate retained evidence. */
  get registers(): ReadonlyMap<string, EventId | LegacyEventId> {
    return new Map(this.#registers);
  }

  /** The EventId of the node's register for `key`, or null when it has none that is not stale. */
  registerEvent(key: string): EventId | LegacyEventId | null {
    return this.#registers.get(key) ?? null;
  }

  /** Whether the recorded checkpoint register for `key` is a `PropertyClear` tombstone. */
  isRegisterCleared(key: string): boolean {
    return this.#clearedRegisters.has(key);
  }
}

function requireNodeId(nodeId: string): void {
  if (typeof nodeId !== 'string' || nodeId.length === 0 || nodeId.includes('\0')) {
    throw recordError('nodeId must be a non-empty string without NUL');
  }
}

function requireOptionalEvent(event: EventId | null, field: string): EventId | null {
  if (event !== null && !(event instanceof EventId)) {
    throw recordError(`${field} must be an EventId or null`);
  }
  return event;
}

/** Reserved transport slot: every qualifying removal now clears immediately. */
function requirePendingRemoves(removes: readonly EventId[]): readonly EventId[] {
  if (removes.length !== 0) {
    throw recordError('pendingRemoves must be empty under node-wide LWW clear semantics');
  }
  return Object.freeze([]);
}

function requireRegisters(
  registers: readonly (readonly [string, EventId | LegacyEventId])[],
): ReadonlyMap<string, EventId | LegacyEventId> {
  const map = new Map<string, EventId | LegacyEventId>();
  let previous = '';
  for (const [key, event] of registers) {
    requireRegisterKey(key, previous);
    if (!(event instanceof EventId) && !(event instanceof LegacyEventId)) {
      throw recordError('register events must be EventIds or admitted legacy identities');
    }
    map.set(key, event);
    previous = key;
  }
  return map;
}

function requireTombstonedDots(dots: readonly string[]): readonly string[] {
  let previous: string | null = null;
  for (const dot of dots) {
    Dot.decode(dot);
    if (previous !== null && previous >= dot) {
      throw recordError('tombstonedDots must be strictly ascending');
    }
    previous = dot;
  }
  return Object.freeze([...dots]);
}

/** A tombstoned dot is never live. */
function requireLiveDots(liveDots: NodeLiveDots | null, tombstonedDots: readonly string[]): NodeLiveDots | null {
  if (liveDots === null) {
    return null;
  }
  if (!(liveDots instanceof NodeLiveDots)) {
    throw recordError('liveDots must be a NodeLiveDots or null');
  }
  if (tombstonedDots.some((dot) => liveDots.dots.includes(dot))) {
    throw recordError('liveDots must not hold a tombstoned dot');
  }
  return liveDots;
}

function requireRegisterKey(key: string, previous: string): void {
  if (typeof key !== 'string' || key.length === 0 || key.includes('\0')) {
    throw recordError('register keys must be non-empty strings without NUL');
  }
  if (previous >= key) {
    throw recordError('register keys must be unique and ascending');
  }
}

function requireClearedRegisters(
  keys: readonly string[],
  registers: ReadonlyMap<string, EventId | LegacyEventId>,
): ReadonlySet<string> {
  const cleared = new Set<string>();
  let previous = '';
  for (const key of keys) {
    requireRegisterKey(key, previous);
    if (!registers.has(key)) {
      throw recordError('cleared register keys must exist in registers');
    }
    cleared.add(key);
    previous = key;
  }
  return cleared;
}

function recordError(message: string): WarpError {
  return new WarpError(`Node lifecycle record ${message}`, 'E_INVALID_SHARD');
}
