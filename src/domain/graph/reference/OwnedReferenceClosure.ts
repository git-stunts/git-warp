/**
 * Why an owned-reference gate is closed. Each refusal has the same code; the
 * reason tells an operator whether the runtime cannot retain owned references
 * yet, or the caller of a reduction forgot its policy (#1313).
 */
export default class OwnedReferenceClosure {
  /** Ends the sentence "owned graph reference admission is closed ...". */
  readonly because: string;

  /** The activation gate is closed (#1200 ruling, amendment 9). */
  static readonly NOT_RETAINED: OwnedReferenceClosure = new OwnedReferenceClosure('until referenced manifests are retained (#821)');

  /** The caller gave no policy, so nothing decided to admit. */
  static readonly NO_POLICY: OwnedReferenceClosure = new OwnedReferenceClosure('because the caller gave no admission policy');

  private constructor(because: string) {
    this.because = because;
    Object.freeze(this);
  }
}
