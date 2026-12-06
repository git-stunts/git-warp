/**
 * Coverage that attests the question is fully answered (#1052): the read reached the end of
 * the underlying question, so no further page exists.
 */
export default class CompleteCoverage {
  static readonly INSTANCE: CompleteCoverage = new CompleteCoverage();

  private constructor() {
    Object.freeze(this);
  }
}
