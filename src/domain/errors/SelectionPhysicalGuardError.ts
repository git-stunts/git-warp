import WarpError from './WarpError.ts';

/**
 * A page of a node or edge selection reached the internal ceiling on the cone records one
 * page may open (#816 S4). The read settles as failed with the cause `CAUSE`.
 * The error names no count, because the count depends on records that the
 * observer did not ask about.
 */
export default class SelectionPhysicalGuardError extends WarpError {
  /** One selection page would open more cone records than its internal guard allows. */
  static readonly E_SELECTION_PHYSICAL_GUARD = 'E_SELECTION_PHYSICAL_GUARD';
  /** The failure cause of the receipt. */
  static readonly CAUSE = 'selection-physical-guard-exceeded';

  constructor() {
    super('A selection page reached its internal limit of cone record reads', SelectionPhysicalGuardError.E_SELECTION_PHYSICAL_GUARD);
    Object.freeze(this);
  }
}
