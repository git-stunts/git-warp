import ConeRecordError from '../../errors/ConeRecordError.ts';
import type ConeConcurrency from './ConeConcurrency.ts';
import ConeConcurrentValue from './ConeConcurrentValue.ts';
import ConeLifecycleEvent from './ConeLifecycleEvent.ts';
import type ConeObservation from './ConeObservation.ts';
import { requireIdentity } from './ConeRecordValidation.ts';
import type ConeRegisterTurn from './ConeRegisterTurn.ts';
import { EventId } from '../../utils/EventId.ts';

/** Immutable last writes and lifecycle effect of one patch on one element. */
export default class ConeElementEffect {
  readonly lifecycle: ConeLifecycleEvent;
  readonly #writes: ReadonlyMap<string, ConeConcurrentValue>;
  /** Property key to the event of the patch's last clear of it. */
  readonly #clears: ReadonlyMap<string, EventId>;

  constructor(
    lifecycle: ConeLifecycleEvent,
    writes: ReadonlyMap<string, ConeConcurrentValue> = new Map(),
    clears: ReadonlyMap<string, EventId> = new Map(),
  ) {
    if (!(lifecycle instanceof ConeLifecycleEvent)) {
      throw new ConeRecordError('Cone element effect needs a lifecycle event');
    }
    this.lifecycle = lifecycle;
    this.#writes = validatedWrites(writes);
    this.#clears = validatedClears(clears);
    Object.freeze(this);
  }

  withLifecycle(lifecycle: ConeLifecycleEvent): ConeElementEffect {
    return new ConeElementEffect(lifecycle, this.#writes, this.#clears);
  }

  withWrite(key: string, value: ConeConcurrentValue): ConeElementEffect {
    const clears = new Map(this.#clears);
    clears.delete(key);
    return new ConeElementEffect(this.lifecycle, new Map([...this.#writes, [key, value]]), clears);
  }

  withClear(key: string, event: EventId): ConeElementEffect {
    const writes = new Map(this.#writes);
    writes.delete(key);
    return new ConeElementEffect(this.lifecycle, writes, new Map([...this.#clears, [key, event]]));
  }

  /** This patch's last admitted write to one register, for source identity validation. */
  value(key: string): ConeConcurrentValue | null {
    return this.#writes.get(key) ?? null;
  }

  /** Settles the overruled clears of each register the patch wrote; `concurrency` is from before the patch. */
  settledClears(concurrency: ConeConcurrency, turn: ConeRegisterTurn): ConeConcurrency {
    return [...this.#clears.keys(), ...this.#writes.keys()]
      .reduce((settled, key) => turn.settle(settled, key, this.#clears.get(key) ?? null), concurrency);
  }

  /** Applies the completed effect under its patch's causal observation. */
  appliedTo(concurrency: ConeConcurrency, observation: ConeObservation): ConeConcurrency {
    let next = concurrency;
    for (const key of this.#clears.keys()) {
      next = next.withRegisterClear(key, observation);
    }
    for (const [key, write] of this.#writes) {
      next = next.withRegisterWrite(key, write, observation);
    }
    return next.withLifecycleEvent(this.lifecycle, observation);
  }
}

function validatedClears(clears: ReadonlyMap<string, EventId>): ReadonlyMap<string, EventId> {
  if (!(clears instanceof Map)) {
    throw new ConeRecordError('Cone element effect needs a register clear map');
  }
  for (const [key, event] of clears) {
    requireIdentity(key, 'property key');
    if (!(event instanceof EventId)) {
      throw new ConeRecordError('Cone element clears must be EventIds');
    }
  }
  return new Map(clears);
}

function validatedWrites(writes: ReadonlyMap<string, ConeConcurrentValue>): ReadonlyMap<string, ConeConcurrentValue> {
  if (!(writes instanceof Map)) {
    throw new ConeRecordError('Cone element effect needs a register write map');
  }
  for (const [key, value] of writes) {
    requireIdentity(key, 'property key');
    if (!(value instanceof ConeConcurrentValue)) {
      throw new ConeRecordError('Cone element writes must be concurrent values');
    }
  }
  return new Map(writes);
}
