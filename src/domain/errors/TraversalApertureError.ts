import OpticQuestionError from './OpticQuestionError.ts';
import type { WarpErrorOptions } from './WarpError.ts';

const TRAVERSAL_APERTURE_CODE = 'E_TRAVERSAL_APERTURE';

/**
 * Thrown when a traversal aperture fails its invariants (#1052): an empty origin, a depth that
 * is not a finite non-negative safe integer, a direction that is not a `TraversalDirection`, an
 * empty or invalid label filter, or a traversal question without a `TraversalAperture`.
 */
export default class TraversalApertureError extends OpticQuestionError {
  constructor(message: string, options: WarpErrorOptions | null = {}) {
    super(message, { ...options, code: options?.code ?? TRAVERSAL_APERTURE_CODE });
  }
}
