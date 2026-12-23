import WriteRaceError from '../errors/WriteRaceError.ts';
import { validateWriterId } from '../utils/RefLayout.ts';
import type { PluralityCausality } from './PluralityCausality.ts';
import type { RaceElement } from './RaceElement.ts';

type WriteRaceKind = 'register' | 'lifecycle';

/**
 * One concurrent write a published write left standing beside its own, never
 * observed by it. It names who raced, not what they wrote: a write's receipt
 * discloses no value its writer was not asked to read.
 */
export default class WriteRace {
  /** A concurrent value of one property, or a concurrent remove of an edited node. */
  readonly kind: WriteRaceKind;
  readonly subject: string;
  /** The raced property of a register race; a lifecycle race has none. */
  readonly key: string | null;
  /** The raced graph element of a lifecycle race; a register race has none. */
  readonly element: RaceElement | null;
  readonly writers: readonly string[];
  /** Raced events no longer retained individually, so not named in `writers`. */
  readonly overflow: number;
  readonly causality: PluralityCausality;

  constructor(fields: {
    readonly kind: WriteRaceKind;
    readonly subject: string;
    readonly key: string | null;
    readonly element?: RaceElement | null;
    readonly writers: readonly string[];
    readonly overflow: number;
    readonly causality: PluralityCausality;
  }) {
    const element = fields.element ?? null;
    WriteRace.#requireKey(fields.kind, fields.key);
    WriteRace.#requireElement(fields.kind, element);
    WriteRace.#requireOverflow(fields.overflow);
    WriteRace.#requireParticipants(fields);
    fields.writers.forEach((writer) => { validateWriterId(writer); });
    this.kind = fields.kind;
    this.subject = fields.subject;
    this.key = fields.key;
    this.element = element;
    this.writers = Object.freeze([...fields.writers]);
    this.overflow = fields.overflow;
    this.causality = fields.causality;
    Object.freeze(this);
  }

  static #requireKey(kind: WriteRaceKind, key: string | null): void {
    const named = kind === 'register' ? key !== null && key.length > 0 : key === null;
    if (!named) {
      throw new WriteRaceError('A register race names one property, and a lifecycle race names none');
    }
  }

  static #requireElement(kind: WriteRaceKind, element: RaceElement | null): void {
    const valid = kind === 'lifecycle' ? element !== null : element === null;
    if (!valid) {
      throw new WriteRaceError('A lifecycle race names one element, and a register race names none');
    }
  }

  /** A race is on something, and someone raced: a named writer, or at least one overflowed event. */
  static #requireParticipants(fields: { readonly subject: string; readonly writers: readonly string[]; readonly overflow: number }): void {
    if (fields.subject.length === 0 || fields.writers.length + fields.overflow === 0) {
      throw new WriteRaceError('A race names its subject, and at least one writer or overflowed event');
    }
  }

  static #requireOverflow(overflow: number): void {
    if (!Number.isSafeInteger(overflow) || overflow < 0) {
      throw new WriteRaceError('A race counts its overflow as a non-negative safe integer');
    }
  }
}
