import ObservationAttemptId from '../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationAttemptSourcePort from '../../src/ports/ObservationAttemptSourcePort.ts';

/** Mints the given attempt ids in order, so a witness can fix each attempt's reservation route (#1356). */
export default class FixedObservationAttemptSource extends ObservationAttemptSourcePort {
  readonly #unused: string[];
  readonly #minted: string[] = [];

  constructor(ids: readonly string[]) {
    super();
    this.#unused = [...ids];
  }

  /** The ids minted so far, in order. */
  get minted(): readonly string[] {
    return Object.freeze([...this.#minted]);
  }

  override next(): ObservationAttemptId {
    const id = this.#unused.shift();
    if (id === undefined) {
      throw new RangeError(`The fixed attempt source has no id left after ${String(this.#minted.length)}`);
    }
    this.#minted.push(id);
    return new ObservationAttemptId(id);
  }
}
