import PatchError from '../errors/PatchError.ts';
import { compareEventIds, EventId } from './EventId.ts';

/** One event of a link as a wire record holds it. The `EventId` constructor checks each field. */
export type PreviousEventWire = Pick<EventId, 'lamport' | 'writerId' | 'patchSha' | 'opIndex'> | null;

/** Refuses a previous-version link that is not an array of EventIds. */
function requireEvents(events: readonly EventId[]): readonly EventId[] {
  if (!Array.isArray(events) || !events.every((event) => event instanceof EventId)) {
    throw new PatchError('A previous-version link must be an array of EventIds');
  }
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
  return events.map(eventFromWire);
}

/** A link in its one form, or `undefined` for a write that recorded none. */
export function optionalPreviousEvents(events: readonly EventId[] | undefined): readonly EventId[] | undefined {
  return events === undefined ? undefined : canonicalPreviousEvents(events);
}
