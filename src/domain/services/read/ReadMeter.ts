/**
 * Charges the records one read takes against the records it may still take (#1052). A
 * charge that would pass the limit is refused and spends nothing, so the read can stop
 * before it reads the record.
 */
export default class ReadMeter {
  static readonly NEVER_CANCELLED = (): boolean => false;

  readonly #limit: number;
  readonly #isCancelled: () => boolean;
  #spent = 0;

  readonly #byteLimit: number;
  #bytes = 0;
  #byteExhausted = false;

  get cancelled(): boolean { return this.#isCancelled(); }
  get bytes(): number { return this.#bytes; }
  get byteExhausted(): boolean { return this.#byteExhausted; }

  chargeBytes(cost: number): boolean {
    if (this.cancelled) { return false; }
    if (cost > this.#byteLimit - this.#bytes) { this.#byteExhausted = true; return false; }
    this.#bytes += cost;
    return true;
  }

  constructor(limit: number, byteLimit = 0, isCancelled = ReadMeter.NEVER_CANCELLED) {
    this.#isCancelled = isCancelled;
    this.#limit = limit;
    this.#byteLimit = byteLimit;
  }

  /**
   * Spends `records` and `bytes` together if both limits allow it, and says whether it did
   * (#1437). A refusal spends neither, so a byte limit never leaves a record charged for a
   * reading that was not emitted.
   */
  chargeReading(records: number, bytes: number): boolean {
    if (this.cancelled || this.#spent + records > this.#limit) {
      return false;
    }
    if (bytes > this.#byteLimit - this.#bytes) {
      this.#byteExhausted = true;
      return false;
    }
    this.#spent += records;
    this.#bytes += bytes;
    return true;
  }

  /** Records charged so far. */
  get spent(): number {
    return this.#spent;
  }

  /** Spends `cost` records if the limit allows it, and says whether it did. */
  charge(cost: number): boolean {
    if (this.cancelled || this.#spent + cost > this.#limit) {
      return false;
    }
    this.#spent += cost;
    return true;
  }
}
