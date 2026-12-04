import OpticQuestionError from '../errors/OpticQuestionError.ts';

/**
 * The question one read asks (#1052). Each kind of question is its own validated, frozen
 * subclass, and the read dispatches on it with `instanceof`. The access boundary and the
 * receipt carry its versioned `name`, such as `node.property/v1`.
 */
export default abstract class OpticQuestion {
  abstract readonly name: string;

  /** The one rule every name in a question obeys: a non-empty string. */
  protected static requireName(value: string, message: string): string {
    if (typeof value !== 'string' || value.length === 0) {
      throw new OpticQuestionError(message);
    }
    return value;
  }
}
