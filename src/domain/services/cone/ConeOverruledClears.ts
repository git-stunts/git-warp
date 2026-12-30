import ConeRecordError from '../../errors/ConeRecordError.ts';
import { compareEventIds, EventId } from '../../utils/EventId.ts';
import { PREVIOUS_EVENTS_LIMIT } from '../../utils/previousEvents.ts';
import type ConeObservation from './ConeObservation.ts';

/**
 * The clears of one register that lost to a concurrent write in event order
 * and that no later write observed (#1669). The register holds only its
 * last write, and a clear has no value to keep among the concurrent values,
 * so without these events a later write could not name the clear.
 *
 * It keeps at most {@link PREVIOUS_EVENTS_LIMIT} events, the limit of a link.
 * One more event passes the limit: the record then says so and keeps no event,
 * because a link that leaves one out would be wrong. That state does not end:
 * nothing can say that a later write observed the events that were left out.
 */
export default class ConeOverruledClears {
  static readonly #none = new ConeOverruledClears([]);

  /** The events in event order, each once; none when the limit was passed. */
  readonly events: readonly EventId[];
  /** Whether the register had more overruled clears than the limit. */
  readonly limitPassed: boolean;

  /** `null` stands for more events than the limit. */
  constructor(events: readonly EventId[] | null) {
    this.events = Object.freeze([...requireEvents(events ?? [])].sort(compareEventIds));
    this.limitPassed = events === null;
    Object.freeze(this);
  }

  static none(): ConeOverruledClears {
    return ConeOverruledClears.#none;
  }

  /** These clears without the ones that `observation` saw, and with `clears`. */
  after(observation: ConeObservation, clears: readonly EventId[]): ConeOverruledClears {
    if (this.limitPassed) {
      return this;
    }
    const events = [...this.events.filter((event) => !observation.observes(event)), ...clears];
    return new ConeOverruledClears(events.length > PREVIOUS_EVENTS_LIMIT ? null : events);
  }

  isEmpty(): boolean {
    return this.events.length === 0 && !this.limitPassed;
  }

  equals(other: ConeOverruledClears): boolean {
    return other.limitPassed === this.limitPassed && other.events.length === this.events.length
      && other.events.every((event, index) => sameEvent(event, this.events[index]));
  }
}

function sameEvent(left: EventId, right: EventId | undefined): boolean {
  return right !== undefined && compareEventIds(left, right) === 0;
}

function requireEvents(events: readonly EventId[]): readonly EventId[] {
  if (!Array.isArray(events) || !events.every((event) => event instanceof EventId)) {
    throw new ConeRecordError('Cone overruled clears must be an array of EventIds');
  }
  if (events.length > PREVIOUS_EVENTS_LIMIT) {
    throw new ConeRecordError(`Cone overruled clears hold at most ${String(PREVIOUS_EVENTS_LIMIT)} events`);
  }
  return events;
}
