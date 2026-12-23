import WarpError from './WarpError.ts';

/** Error code of a traversal page that would open more cone records than its internal guard allows (#1437). */
export const E_TRAVERSAL_PHYSICAL_GUARD = 'E_TRAVERSAL_PHYSICAL_GUARD';

/**
 * A traversal page reached the internal ceiling on the cone records one page
 * may open (#1437). The read settles as failed with the cause `CAUSE`. The
 * error names no count: how many records a page opened is not an answer the
 * observer may see.
 */
export default class TraversalPhysicalGuardError extends WarpError {
  /** The failure cause of the receipt. */
  static readonly CAUSE = 'traversal-physical-guard-exceeded';

  constructor() {
    super('A traversal page reached its internal limit of cone record reads', E_TRAVERSAL_PHYSICAL_GUARD);
    Object.freeze(this);
  }
}
