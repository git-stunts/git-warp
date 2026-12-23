import ConeRecordError from '../../errors/ConeRecordError.ts';
import TraversalPhysicalGuardError from '../../errors/TraversalPhysicalGuardError.ts';

/** The internal ceiling of a traversal page when its executor names none. */
export const DEFAULT_MAX_PHYSICAL_RECORDS = 100_000;

/** What bounds the cone records one traversal page opens. Internal: no public option sets it. */
export type PhysicalReadGuardOptions = { readonly maxPhysicalRecords?: number };

/**
 * Counts every cone record that one traversal page asks its store for, and
 * stops the page at a ceiling (#1437, Dual-Meter accounting). It is the
 * second meter of a traversal: the `ReadMeter` charges what the observer may
 * see, and this guard counts the real storage work, with no discount. The
 * observer sees neither its count nor its ceiling. A page that passes the
 * ceiling fails; it does not end as budget-exhausted.
 */
export default class PhysicalReadGuard {
  readonly maxRecords: number;
  #total = 0;

  constructor(options: PhysicalReadGuardOptions = {}) {
    const maxRecords = options.maxPhysicalRecords ?? DEFAULT_MAX_PHYSICAL_RECORDS;
    if (!Number.isSafeInteger(maxRecords) || maxRecords < 0) {
      throw new ConeRecordError('A physical read guard needs a non-negative record ceiling');
    }
    this.maxRecords = maxRecords;
    Object.freeze(this);
  }

  /** The cone records asked for so far. */
  get total(): number {
    return this.#total;
  }

  /** Counts `records` more reads before they happen; throws when they would pass the ceiling, and counts nothing. */
  admit(records: number): void {
    if (this.#total + records > this.maxRecords) {
      throw new TraversalPhysicalGuardError();
    }
    this.#total += records;
  }
}
