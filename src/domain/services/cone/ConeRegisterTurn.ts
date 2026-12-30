import { compareEventIds, type EventId } from '../../utils/EventId.ts';
import type ConeConcurrency from './ConeConcurrency.ts';
import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import type ConeNodeRecord from './ConeNodeRecord.ts';
import type ConeObservation from './ConeObservation.ts';

/** A record before one patch, the same record after its writes, and what the patch observed. */
type TurnFields = {
  readonly before: ConeNodeRecord | ConeEdgeRecord;
  readonly after: ConeNodeRecord | ConeEdgeRecord;
  readonly observation: ConeObservation;
};

/**
 * What one patch does to the overruled clears of a register (#1669). The
 * reducer already chose the winner of each register. A clear is overruled
 * when it is not that winner and no write observed it: the clear that the
 * register held before the patch, or the clear that the patch itself wrote.
 */
export default class ConeRegisterTurn {
  readonly #before: ConeNodeRecord | ConeEdgeRecord;
  readonly #after: ConeNodeRecord | ConeEdgeRecord;
  readonly #observation: ConeObservation;

  constructor(fields: TurnFields) {
    this.#before = fields.before;
    this.#after = fields.after;
    this.#observation = fields.observation;
    Object.freeze(this);
  }

  /**
   * The record's concurrency from before the patch, with the overruled clears
   * of register `key` settled. `clear` is the patch's own last clear of the
   * register, or null when its last write is a set.
   */
  settle(concurrency: ConeConcurrency, key: string, clear: EventId | null): ConeConcurrency {
    const winner = this.#after.registerEvent(key);
    const displaced = this.#unobserved(this.#before.registerClear(key));
    const written = clear === null || concurrency.register(key).knows(clear) ? null : clear;
    const overruled = [displaced, written].filter((event): event is EventId => event !== null && !sameEvent(event, winner));
    return concurrency.withOverruledClears(key, concurrency.overruledClears(key).after(this.#observation, overruled));
  }

  #unobserved(event: EventId | null): EventId | null {
    return event === null || this.#observation.observes(event) ? null : event;
  }
}

function sameEvent(event: EventId, winner: EventId | null): boolean {
  return winner !== null && compareEventIds(event, winner) === 0;
}
