import WarpError from './WarpError.ts';

/** Error code of a node selection page that would open more cone records than its internal guard allows (#816 S4). */
export const E_SELECTION_PHYSICAL_GUARD = 'E_SELECTION_PHYSICAL_GUARD';

/**
 * A node selection page reached the internal ceiling on the cone records one
 * page may open (#816 S4). The read settles as failed with the cause `CAUSE`.
 * The error names no count, because the count depends on records that the
 * observer did not ask about.
 */
export default class SelectionPhysicalGuardError extends WarpError {
  /** The failure cause of the receipt. */
  static readonly CAUSE = 'selection-physical-guard-exceeded';

  constructor() {
    super('A node selection page reached its internal limit of cone record reads', E_SELECTION_PHYSICAL_GUARD);
    Object.freeze(this);
  }
}
