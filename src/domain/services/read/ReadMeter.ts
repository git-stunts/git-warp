/**
 * Charges the records one read takes against the records it may still take (#1052). A
 * charge that would pass the limit is refused and spends nothing, so the read can stop
 * before it reads the record.
 */
export default class ReadMeter {
  readonly #limit: number;
  #spent = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** Records charged so far. */
  get spent(): number {
    return this.#spent;
  }

  /** Spends `cost` records if the limit allows it, and says whether it did. */
  charge(cost: number): boolean {
    if (this.#spent + cost > this.#limit) {
      return false;
    }
    this.#spent += cost;
    return true;
  }
}
