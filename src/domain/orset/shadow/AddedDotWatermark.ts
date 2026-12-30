import type { Dot } from "../../crdt/Dot.ts";

/**
 * The highest dot counter that each writer has added (#1120).
 *
 * A writer chain mints increasing counters, so an add above the watermark of
 * its writer carries a dot that was not added before. An add at or below the
 * watermark can repeat a dot: stored history from before dot minting was
 * fixed holds one dot on more than one element (#1022), and an order of
 * delivery that is not the chain order looks the same. The watermark costs
 * one number for each writer, not one record for each dot.
 */
export default class AddedDotWatermark {
  readonly #highest = new Map<string, number>();

  constructor() {
    Object.freeze(this);
  }

  /** Records the add, and returns whether an earlier add can have carried the same dot. */
  record(dot: Dot): boolean {
    if (dot.counter <= (this.#highest.get(dot.writerId) ?? 0)) {
      return true;
    }
    this.#highest.set(dot.writerId, dot.counter);
    return false;
  }
}
