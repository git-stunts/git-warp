import ConeRecordError from '../../errors/ConeRecordError.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import ConeConcurrentValue from './ConeConcurrentValue.ts';
import ConeConcurrentSet from './ConeConcurrentSet.ts';
import ConeEvictedValue from './ConeEvictedValue.ts';
import ConeLifecycleEvent from './ConeLifecycleEvent.ts';
import type ConeObservation from './ConeObservation.ts';
import { requireIdentity } from './ConeRecordValidation.ts';

/** The sets one element retains. */
export type ConeConcurrencySets = {
  readonly registers: ReadonlyMap<string, ConeConcurrentSet<ConeConcurrentValue>>;
  readonly lifecycle: ConeConcurrentSet<ConeLifecycleEvent>;
};

/** Which of an element's sets can hold a race, known without loading the sets. */
export type ConeConcurrencyHint = {
  /** Register keys whose set holds a second member or a counted eviction. */
  readonly racedKeys: readonly string[];
  /** Whether the lifecycle set holds a remove and an edit, or a counted eviction. */
  readonly lifecycleRaced: boolean;
};

/** Stored sets, decoded on first use, and the hint stored beside them. */
export type ConeDeferredConcurrency = {
  readonly hint: ConeConcurrencyHint;
  readonly load: () => ConeConcurrencySets;
};

/**
 * The concurrent events one node or edge retains (#1039): per property key
 * the register's concurrent writes, and the element's concurrent lifecycle
 * effects (removes against adds and edits). The LWW winner of each register
 * stays in the record's registers exactly as the reducer chose it; these sets
 * only say which other writes raced it.
 *
 * A stored record's sets load on first use. Its hint says which sets can hold
 * a race, so a Reading of a register nothing raced never decodes them.
 */
export default class ConeConcurrency {
  /** The sets, or until first use the loader that decodes them. */
  #source: ConeConcurrencySets | (() => ConeConcurrencySets);
  readonly #hint: ConeConcurrencyHint;

  constructor(fields: ConeConcurrencySets | ConeDeferredConcurrency) {
    if ('load' in fields) {
      this.#source = fields.load;
      this.#hint = Object.freeze({ racedKeys: Object.freeze([...fields.hint.racedKeys]), lifecycleRaced: fields.hint.lifecycleRaced });
    } else {
      const sets = requireSets(fields);
      this.#source = sets;
      this.#hint = hintOf(sets);
    }
    Object.freeze(this);
  }

  static empty(): ConeConcurrency {
    return new ConeConcurrency({ registers: new Map(), lifecycle: ConeConcurrentSet.empty() });
  }

  get registers(): ReadonlyMap<string, ConeConcurrentSet<ConeConcurrentValue>> {
    return new Map(this.#loaded().registers);
  }

  get lifecycle(): ConeConcurrentSet<ConeLifecycleEvent> {
    return this.#loaded().lifecycle;
  }

  /** Which sets can hold a race, without loading them. */
  hint(): ConeConcurrencyHint {
    return this.#hint;
  }

  /** The concurrent writes of one register; empty when none was folded. */
  register(key: string): ConeConcurrentSet<ConeConcurrentValue> {
    return this.#loaded().registers.get(key) ?? ConeConcurrentSet.empty();
  }

  /** This concurrency after folding one register write observed as `observation`. */
  withRegisterWrite(key: string, write: ConeConcurrentValue, observation: ConeObservation): ConeConcurrency {
    if (!(write instanceof ConeConcurrentValue)) {
      throw new ConeRecordError('Cone register writes must be concurrent values');
    }
    const registers = new Map(this.#loaded().registers);
    registers.set(key, this.register(key).with(write, observation));
    return new ConeConcurrency({ registers, lifecycle: this.lifecycle });
  }

  /** This concurrency after folding one register clear observed as `observation`. */
  withRegisterClear(key: string, observation: ConeObservation): ConeConcurrency {
    const registers = new Map(this.#loaded().registers);
    const retired = this.register(key).retire(observation);
    if (retired.isEmpty()) {
      registers.delete(key);
    } else {
      registers.set(key, retired);
    }
    return new ConeConcurrency({ registers, lifecycle: this.lifecycle });
  }

  /** This concurrency after folding one lifecycle effect observed as `observation`. */
  withLifecycleEvent(event: ConeLifecycleEvent, observation: ConeObservation): ConeConcurrency {
    if (!(event instanceof ConeLifecycleEvent)) {
      throw new ConeRecordError('Cone lifecycle writes must be lifecycle events');
    }
    return new ConeConcurrency({ registers: this.#loaded().registers, lifecycle: this.lifecycle.with(event, observation) });
  }

  isEmpty(): boolean {
    return this.#loaded().registers.size === 0 && this.lifecycle.isEmpty();
  }

  equals(other: ConeConcurrency): boolean {
    const left = this.#loaded();
    const right = other.#loaded();
    return right.lifecycle.equals(left.lifecycle) && right.registers.size === left.registers.size
      && [...right.registers].every(([key, set]) => left.registers.get(key)?.equals(set) === true);
  }

  #loaded(): ConeConcurrencySets {
    if (typeof this.#source === 'function') {
      this.#source = requireSets(this.#source());
    }
    return this.#source;
  }
}

function hintOf(sets: ConeConcurrencySets): ConeConcurrencyHint {
  const racedKeys = [...sets.registers].filter(([, set]) => set.members.length > 1 || set.overflow > 0).map(([key]) => key);
  const roles = new Set(sets.lifecycle.members.map((member) => member.role));
  return Object.freeze({
    racedKeys: Object.freeze(racedKeys),
    lifecycleRaced: roles.size > 1 || sets.lifecycle.overflow > 0,
  });
}

function requireSets(fields: ConeConcurrencySets): ConeConcurrencySets {
  requireLifecycleSet(fields.lifecycle);
  return Object.freeze({ registers: requireRegisterSets(fields.registers), lifecycle: fields.lifecycle });
}

function requireLifecycleSet(set: ConeConcurrentSet<ConeLifecycleEvent>): void {
  if (!(set instanceof ConeConcurrentSet)) {
    throw new ConeRecordError('Cone concurrency lifecycle must be a concurrent set');
  }
  if (!set.members.every((member) => member instanceof ConeLifecycleEvent)
    || ![...set.evicted.values()].every((member) => member instanceof ConeLifecycleEvent)) {
    throw new ConeRecordError('Cone lifecycle sets must contain only lifecycle events');
  }
}

function requireRegisterSets(
  registers: ReadonlyMap<string, ConeConcurrentSet<ConeConcurrentValue>>,
): ReadonlyMap<string, ConeConcurrentSet<ConeConcurrentValue>> {
  requireRegisterMap(registers);
  for (const [key, set] of registers) {
    requireIdentity(key, 'register key');
    if (!(set instanceof ConeConcurrentSet)) {
      throw new ConeRecordError('Cone concurrency registers must hold concurrent sets', { context: { key } });
    }
    if (!set.members.every((member) => member instanceof ConeConcurrentValue)
      || ![...set.evicted.values()].every((member) => member instanceof ConeEvictedValue)) {
      throw new ConeRecordError('Cone register sets must contain only concurrent values and evicted values', { context: { key } });
    }
  }
  return new Map([...registers].sort(([left], [right]) => compareStrings(left, right)));
}

function requireRegisterMap(registers: ReadonlyMap<string, ConeConcurrentSet<ConeConcurrentValue>>): void {
  if (!(registers instanceof Map)) {
    throw new ConeRecordError('Cone concurrency registers must be a Map');
  }
}
