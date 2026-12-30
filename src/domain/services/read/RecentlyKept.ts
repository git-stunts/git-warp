/** The weight that the kept values of one page may have together. */
const MAX_KEPT_WEIGHT = 65_536;

type Kept<Value> = { readonly value: Value; readonly weight: number };

/**
 * What one page of a selection worked out last, by element (#816 S4), so a later add of the same
 * element neither reads nor scans its record again. The weight of a decision is the adds it
 * holds. The kept values weigh at most `maxWeight` together; the value kept last always stays,
 * because its record is in memory anyway.
 */
export default class RecentlyKept<Value> {
  readonly #maxWeight: number;
  /** By element, the one used longest ago first. */
  readonly #kept = new Map<string, Kept<Value>>();
  #weight = 0;

  constructor(maxWeight = MAX_KEPT_WEIGHT) {
    this.#maxWeight = maxWeight;
    Object.freeze(this);
  }

  /** The kept value of an element, which becomes the one used last, or null. */
  recall(id: string): Value | null {
    const kept = this.#kept.get(id);
    if (kept === undefined) {
      return null;
    }
    this.#kept.delete(id);
    this.#kept.set(id, kept);
    return kept.value;
  }

  /** Keeps the value of an element that has none, and drops the ones used longest ago that no longer fit. */
  keep(id: string, value: Value, weight: number): void {
    this.#kept.set(id, { value, weight });
    this.#weight += weight;
    for (const [oldest, dropped] of this.#kept) {
      if (this.#weight <= this.#maxWeight || oldest === id) {
        return;
      }
      this.#kept.delete(oldest);
      this.#weight -= dropped.weight;
    }
  }
}
