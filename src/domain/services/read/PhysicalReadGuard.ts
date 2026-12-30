import ConeRecordError from '../../errors/ConeRecordError.ts';
import type WarpError from '../../errors/WarpError.ts';
import TraversalPhysicalGuardError from '../../errors/TraversalPhysicalGuardError.ts';

/** The internal ceiling of a page when its executor names none. */
export const DEFAULT_MAX_PHYSICAL_RECORDS = 100_000;

/** What bounds the cone records one page opens. Internal: no public option sets it. */
export type PhysicalReadGuardOptions = { readonly maxPhysicalRecords?: number };

/**
 * Counts every cone record that one page of a traversal (#1437, Dual-Meter
 * accounting) or a node selection (#816 S4) asks its store for, and stops the
 * page at a ceiling. It is the second meter of such a read: the `ReadMeter`
 * charges what the observer may see, and this guard counts the real storage
 * work, with no discount. The observer sees neither its count nor its ceiling.
 * A page that passes the ceiling fails; it does not end as budget-exhausted.
 */
export default class PhysicalReadGuard {
  readonly maxRecords: number;
  readonly #refusal: () => WarpError;
  #total = 0;

  /** `refusal` makes the error of a page that passes the ceiling: a traversal's, unless the caller names another. */
  constructor(options: PhysicalReadGuardOptions = {}, refusal: () => WarpError = () => new TraversalPhysicalGuardError()) {
    this.maxRecords = requireCeiling(options);
    this.#refusal = refusal;
    Object.freeze(this);
  }

  /** The cone records asked for so far. */
  get total(): number {
    return this.#total;
  }

  /** Counts `records` more reads before they happen; throws when they would pass the ceiling, and counts nothing. */
  admit(records: number): void {
    if (this.#total + records > this.maxRecords) {
      throw this.#refusal();
    }
    this.#total += records;
  }
}

function requireCeiling(options: PhysicalReadGuardOptions): number {
  const maxRecords = options.maxPhysicalRecords ?? DEFAULT_MAX_PHYSICAL_RECORDS;
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 0) {
    throw new ConeRecordError('A physical read guard needs a non-negative record ceiling');
  }
  return maxRecords;
}
