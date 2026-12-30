import type GraphReference from './GraphReference.ts';
import OwnedGraphReference from './OwnedGraphReference.ts';
import OwnedReferenceAdmissionClosed from './OwnedReferenceAdmissionClosed.ts';
import OwnedReferenceClosure from './OwnedReferenceClosure.ts';

/**
 * The activation gate of the #1200 ruling (amendment 9, M6). Owned-reference
 * admission stays closed until #821 guarantees that referenced manifests and
 * their content are preserved. #821 opens it by setting this one constant.
 * Live references are not gated.
 */
export const OWNED_REFERENCE_ADMISSION_OPEN = false;

/** Applies the activation gate to one reference before the public write path admits it. */
export default class OwnedReferenceActivation {
  readonly #open: boolean;
  readonly #closure: OwnedReferenceClosure;

  /** The production gate; tests construct a gate in either state through {@link OwnedReferenceActivation.forState}. */
  static readonly CURRENT: OwnedReferenceActivation = new OwnedReferenceActivation({ open: OWNED_REFERENCE_ADMISSION_OPEN });

  /** The closed gate of a caller that gave none (#1313). */
  static readonly #UNGIVEN: OwnedReferenceActivation = new OwnedReferenceActivation({ open: false, closure: OwnedReferenceClosure.NO_POLICY });

  private constructor(state: { readonly open: boolean; readonly closure?: OwnedReferenceClosure }) {
    this.#open = state.open;
    this.#closure = state.closure ?? OwnedReferenceClosure.NOT_RETAINED;
    Object.freeze(this);
  }

  /** A gate in the given state, for #821's acceptance tests. */
  static forState(state: { readonly open: boolean }): OwnedReferenceActivation {
    return new OwnedReferenceActivation(state);
  }

  /**
   * `injected`, or the closed gate when the caller gave none. The only place
   * that resolves an absent gate; it never answers the production gate.
   */
  static orClosed(injected: OwnedReferenceActivation | undefined): OwnedReferenceActivation {
    return injected ?? OwnedReferenceActivation.#UNGIVEN;
  }

  /** `reference` when the gate admits it; a typed refusal for an owned reference while the gate is closed. */
  admit<TReference extends GraphReference>(reference: TReference): TReference | OwnedReferenceAdmissionClosed {
    if (reference instanceof OwnedGraphReference && !this.#open) {
      return new OwnedReferenceAdmissionClosed(reference, this.#closure);
    }
    return reference;
  }

  /** Why the gate is closed; it has no meaning while the gate is open. */
  get closure(): OwnedReferenceClosure {
    return this.#closure;
  }

  get isOpen(): boolean {
    return this.#open;
  }
}
