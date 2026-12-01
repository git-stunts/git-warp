import ObservationAttemptId from '../domain/services/custody/ObservationAttemptId.ts';
import ObservationAttemptSourcePort from '../ports/ObservationAttemptSourcePort.ts';

/**
 * An attempt-id source over a function that returns each id as text (#1249). Each id
 * is validated when it is minted, so a malformed one fails the attempt that asked for it.
 */
export default class MintedAttemptSource extends ObservationAttemptSourcePort {
  readonly #mint: () => string;

  constructor(mint: () => string) {
    super();
    this.#mint = mint;
    Object.freeze(this);
  }

  override next(): ObservationAttemptId {
    return new ObservationAttemptId(this.#mint());
  }
}
