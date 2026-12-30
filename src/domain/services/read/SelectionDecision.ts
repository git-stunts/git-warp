import type { Dot } from '../../crdt/Dot.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import { compareStrings } from '../../utils/StringComparison.ts';

/** How a selected element is emitted: the adds the walk can meet it at, and its reading, made when the page needs it. */
type Emission<Reading> = { readonly places: Iterable<Dot>; readonly reading: () => Reading };

type SelectionDecisionFields<Reading> = {
  /** The node id or edge key. */
  readonly id: string;
  /** The adds this decision keeps in memory. */
  readonly adds: number;
  /**
   * The adds that carry the element's bit in each index, by index name; an index that is not here
   * has none. Null for an index that the decision cannot check, because it read no record.
   */
  readonly carriers: ReadonlyMap<string, ReadonlySet<string> | null>;
  /** Null when the element is not selected. */
  readonly emission: Emission<Reading> | null;
};

/**
 * What a selection decided about one node or edge (#816 S4), worked out once. An element can be
 * a member at many adds, so each member must cost the same, however many adds its record holds.
 */
export default class SelectionDecision<Reading> {
  readonly id: string;
  readonly adds: number;
  readonly #carriers: ReadonlyMap<string, ReadonlySet<string> | null>;
  readonly #first: Dot | null;
  readonly #emission: Emission<Reading> | null;

  constructor(fields: SelectionDecisionFields<Reading>) {
    this.id = fields.id;
    this.adds = fields.adds;
    this.#carriers = fields.carriers;
    this.#emission = fields.emission;
    this.#first = firstOf(fields.emission?.places ?? []);
    Object.freeze(this);
  }

  /** True when the add `dot` carries the element's bit in `index`, or when nothing was read that could deny it. */
  carries(index: SelectionIndex, dot: string): boolean {
    const carriers = this.#carriers.get(index.toString());
    return carriers === null || carriers?.has(dot) === true;
  }

  /** What the walk emits at `dot`: the reading of a selected element at the first of its places, null anywhere else. */
  emissionAt(dot: Dot): (() => Reading) | null {
    return this.#emission !== null && this.#first !== null && precedence(this.#first, dot) === 0 ? this.#emission.reading : null;
  }
}

function firstOf(dots: Iterable<Dot>): Dot | null {
  let first: Dot | null = null;
  for (const dot of dots) {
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
