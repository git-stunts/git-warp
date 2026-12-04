import type GraphReference from './GraphReference.ts';
import OwnedGraphReference from './OwnedGraphReference.ts';
import OwnedReferenceAdmissionClosed from './OwnedReferenceAdmissionClosed.ts';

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

  /** The production gate; tests construct a gate in either state through {@link OwnedReferenceActivation.forState}. */
  static readonly CURRENT: OwnedReferenceActivation = new OwnedReferenceActivation({ open: OWNED_REFERENCE_ADMISSION_OPEN });

  private constructor(state: { readonly open: boolean }) {
    this.#open = state.open;
    Object.freeze(this);
  }

  /** A gate in the given state, for #821's acceptance tests. */
  static forState(state: { readonly open: boolean }): OwnedReferenceActivation {
    return new OwnedReferenceActivation(state);
  }

  /** `reference` when the gate admits it; a typed refusal for an owned reference while the gate is closed. */
  admit<TReference extends GraphReference>(reference: TReference): TReference | OwnedReferenceAdmissionClosed {
    if (reference instanceof OwnedGraphReference && !this.#open) {
      return new OwnedReferenceAdmissionClosed(reference);
    }
    return reference;
  }

  get isOpen(): boolean {
    return this.#open;
  }
}
