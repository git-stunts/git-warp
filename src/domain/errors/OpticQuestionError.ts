import OpticError from './OpticError.ts';
import type { WarpErrorOptions } from './WarpError.ts';

const OPTIC_QUESTION_CODE = 'E_OPTIC_QUESTION';

/**
 * Thrown when a read question fails its invariants: an empty subject or key, or a value
 * that is not an `OpticQuestion` where one is required (#1052).
 */
export default class OpticQuestionError extends OpticError {
  constructor(message: string, options: WarpErrorOptions | null = {}) {
    super(message, { ...options, code: options?.code ?? OPTIC_QUESTION_CODE });
  }
}
