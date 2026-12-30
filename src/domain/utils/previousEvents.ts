import PatchError from '../errors/PatchError.ts';
import { compareEventIds, EventId } from './EventId.ts';

/** Refuses a previous-version link that is not an array of EventIds. */
function requireEvents(events: readonly EventId[]): readonly EventId[] {
  if (!Array.isArray(events) || !events.every((event) => event instanceof EventId)) {
    throw new PatchError('A previous-version link must be an array of EventIds', { code: 'E_PATCH_PREVIOUS_EVENTS' });
  }
  return events;
}

/**
 * The previous-version link of one property write (#1334): the events of the
 * versions of the value that the write replaces.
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

/** A link in its one form, or `undefined` for a write that recorded none. */
export function optionalPreviousEvents(events: readonly EventId[] | undefined): readonly EventId[] | undefined {
  return events === undefined ? undefined : canonicalPreviousEvents(events);
}
