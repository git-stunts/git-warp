import PatchError from '../errors/PatchError.ts';
import { compareEventIds, EventId } from './EventId.ts';

/**
 * The most events one link names: one for each writer chain that a graph
 * admits (`WARP_WRITER_LIMIT`), because concurrent versions come from
 * different chains.
 */
export const PREVIOUS_EVENTS_LIMIT = 4096;

/** Refuses a link that names more events than {@link PREVIOUS_EVENTS_LIMIT}. */
export function requirePreviousEventsCount(count: number): void {
  if (count > PREVIOUS_EVENTS_LIMIT) {
    throw new PatchError(`A previous-version link names at most ${String(PREVIOUS_EVENTS_LIMIT)} events`, { context: { count, limit: PREVIOUS_EVENTS_LIMIT } });
  }
}

/** One event of a link as a wire record holds it. The `EventId` constructor checks each field. */
export type PreviousEventWire = Pick<EventId, 'lamport' | 'writerId' | 'patchSha' | 'opIndex'> | null;

/** Refuses a previous-version link that is not an array of EventIds. */
function requireEvents(events: readonly EventId[]): readonly EventId[] {
  if (!Array.isArray(events) || !events.every((event) => event instanceof EventId)) {
    throw new PatchError('A previous-version link must be an array of EventIds');
  }
  requirePreviousEventsCount(events.length);
  return events;
}

/**
 * The previous-version link of one property write (#1334): the events of the
 * versions of the value that the write's captured basis held.
 *
 * A link is a set. This function gives it one form: event order, each event
 * once, frozen. One write then has one encoding. An empty link is a first
 * write. A write without a link (an old patch) has no array at all, so a
 * caller holds `undefined` for it and never passes it here.
 */
export function canonicalPreviousEvents(events: readonly EventId[]): readonly EventId[] {
  const ordered: EventId[] = [];
  for (const event of [...requireEvents(events)].sort(compareEventIds)) {
    const last = ordered.at(-1);
    if (last === undefined || compareEventIds(last, event) !== 0) {
      ordered.push(event);
    }
  }
  return Object.freeze(ordered);
}

function eventFromWire(entry: PreviousEventWire): EventId {
  if (entry === null) {
    throw new PatchError('An event of a previous-version link must be a record');
  }
  return entry instanceof EventId ? entry : new EventId(entry.lamport, entry.writerId, entry.patchSha, entry.opIndex);
}

/**
 * The link of a property operation that arrived as a plain record, as sync
 * delivers it. An absent field stays `undefined`: the link is missing.
 */
export function hydratePreviousEvents(events: readonly PreviousEventWire[] | undefined): readonly EventId[] | undefined {
  if (events === undefined) {
    return undefined;
  }
  if (!Array.isArray(events)) {
    throw new PatchError('A previous-version link must be an array of events');
  }
  requirePreviousEventsCount(events.length);
  return events.map(eventFromWire);
}

/**
 * A fixed total order of the links that two forms of one event carry, so a
 * join does not depend on argument order. A missing link is least. Two links
 * compare event by event; when one is the start of the other, the longer is
 * greater. The order has no causal meaning.
 */
export function comparePreviousEvents(left: readonly EventId[] | undefined, right: readonly EventId[] | undefined): number {
  return left === undefined || right === undefined
    ? Number(left !== undefined) - Number(right !== undefined)
    : compareLinks(left, right);
}

function compareLinks(left: readonly EventId[], right: readonly EventId[]): number {
  for (const [index, event] of left.entries()) {
    const other = right[index];
    const order = other === undefined ? 1 : compareEventIds(event, other);
    if (order !== 0) {
      return order;
    }
  }
  return left.length - right.length;
}

/** A link in its one form, or `undefined` for a write that recorded none. */
export function optionalPreviousEvents(events: readonly EventId[] | undefined): readonly EventId[] | undefined {
  return events === undefined ? undefined : canonicalPreviousEvents(events);
}
