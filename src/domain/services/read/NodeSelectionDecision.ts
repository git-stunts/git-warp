import { Dot } from '../../crdt/Dot.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import ConeElementPresence from '../cone/ConeElementPresence.ts';
import type ConeNodeRecord from '../cone/ConeNodeRecord.ts';

/**
 * What one node record says to a node selection (#816 S4), worked out once. A node that was
 * added again many times is a member at each live add, so each member must cost the same,
 * however many adds the record holds.
 */
export default class NodeSelectionDecision {
  readonly record: ConeNodeRecord;
  /** True when the node shows every index of the selection. */
  readonly meets: boolean;
  /** The adds the record holds: what this decision keeps in memory. */
  readonly adds: number;
  readonly #presence: ConeElementPresence;
  readonly #carriers: ReadonlySet<string>;
  readonly #live: ReadonlySet<string>;
  readonly #first: Dot | null;

  constructor(record: ConeNodeRecord, indexes: readonly SelectionIndex[]) {
    this.record = record;
    this.#presence = ConeElementPresence.of(record);
    this.#carriers = new Set(this.#presence.carriers.map((dot) => Dot.encode(dot)));
    this.#live = record.liveDots();
    this.#first = firstOf(this.#live);
    this.meets = indexes.every((index) => this.#presence.shows(index));
    this.adds = this.#carriers.size;
    Object.freeze(this);
  }

  /** True when the add `dot` carries the node's bit in `index`. */
  carries(index: SelectionIndex, dot: string): boolean {
    return this.#presence.shows(index) && this.#carriers.has(dot);
  }

  /** True when `dot` is a live add of the node. */
  holdsLive(dot: string): boolean {
    return this.#live.has(dot);
  }

  /** True when the walk emits the node at `dot`: it meets the selection, and `dot` is its first live add. */
  emitsAt(dot: Dot): boolean {
    return this.meets && this.#first !== null && precedence(this.#first, dot) === 0;
  }
}

function firstOf(live: ReadonlySet<string>): Dot | null {
  let first: Dot | null = null;
  for (const encoded of live) {
    const dot = Dot.decode(encoded);
    if (first === null || precedence(dot, first) < 0) {
      first = dot;
    }
  }
  return first;
}

/** The order of the walk: by writer, then counter. */
function precedence(left: Dot, right: Dot): number {
  return compareStrings(left.writerId, right.writerId) || left.counter - right.counter;
}
