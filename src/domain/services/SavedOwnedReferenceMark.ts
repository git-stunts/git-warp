/**
 * Whether a saved checkpoint was marked at creation as holding owned graph
 * reference facts (#1310, ruling on #1310 issuecomment-7420032234). The
 * checkpoint store maps its commit trailer to this value, so a basis reader
 * refuses a marked checkpoint while owned admission is closed without
 * decoding any state. Ownership facts are grow-only, so a state that held one
 * when it was saved still holds it.
 *
 * #814 deletes this mark with the legacy checkpoint-tail path.
 */
export default class SavedOwnedReferenceMark {
  /** The checkpoint holds no owned graph reference fact. */
  static readonly NONE: SavedOwnedReferenceMark = new SavedOwnedReferenceMark({ held: false });
  /** The checkpoint holds at least one owned graph reference fact. */
  static readonly HELD: SavedOwnedReferenceMark = new SavedOwnedReferenceMark({ held: true });

  readonly holdsOwnedFacts: boolean;

  private constructor(state: { readonly held: boolean }) {
    this.holdsOwnedFacts = state.held;
    Object.freeze(this);
  }
}
