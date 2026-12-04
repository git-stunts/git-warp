import WarpError from '../../errors/WarpError.ts';

/** An attempt custody cancelled, from a cancel or an abandoned unarmed attempt. */
export const ATTEMPT_CANCELLED = 'attempt-cancelled';
/** Custody had no slot to reserve. */
export const CAPACITY_EXHAUSTED = 'retention-capacity-exhausted';
/** A grant that changed between submission and arming. */
export const AUTHORITY_CHANGED = 'authority-changed';
/** What a revocation cause starts with, before the access port's own cause. */
export const ACCESS_DENIED_PREFIX = 'access-denied: ';
/** What a custody refusal's cause starts with, before custody's own reason. */
export const RETENTION_REFUSED_PREFIX = 'retention-refused-';

/** Where custody left an attempt that cannot have published: cancelled, or never reserved. */
export type FreedCustodyPhase = 'cancelled' | 'not-reserved';

/**
 * The cause an unpublished outcome records, checked against the custody state it was decided in
 * (#1074 review F-26). Custody records that an attempt was cancelled or never reserved, not why, so
 * a cause is supported by its family. A cancelled attempt was cancelled, revoked or refused after
 * its reservation. An attempt custody never reserved was refused at its reservation. Within a
 * family, custody cannot tell one revocation or refusal from another.
 */
export default class UnpublishedWriteCause {
  readonly text: string;

  constructor(text: string) {
    if (text.length === 0) {
      throw new WarpError('An unpublished write cause is not empty', 'E_WRITE_OUTCOME');
    }
    this.text = text;
    Object.freeze(this);
  }

  /** Whether custody's state `phase` can have produced this cause. */
  supportedBy(phase: FreedCustodyPhase): boolean {
    return phase === 'cancelled' ? this.#afterReservation() : this.text === CAPACITY_EXHAUSTED || this.#refused();
  }

  #afterReservation(): boolean {
    return this.text === ATTEMPT_CANCELLED || this.text === AUTHORITY_CHANGED || this.text.startsWith(ACCESS_DENIED_PREFIX) || this.#refused();
  }

  #refused(): boolean {
    return this.text.startsWith(RETENTION_REFUSED_PREFIX) && this.text.length > RETENTION_REFUSED_PREFIX.length;
  }
}
