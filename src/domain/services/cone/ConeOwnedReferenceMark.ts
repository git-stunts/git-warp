import OwnedGraphReference from '../../graph/reference/OwnedGraphReference.ts';
import ReferenceAttach from '../../types/ops/ReferenceAttach.ts';

/**
 * Whether a cone basis holds owned graph reference facts (#1310, ruling on
 * #1310 issuecomment-7414903894). Ownership facts are grow-only: removal,
 * clearing and compaction keep them, so once a fold admits an owned attach,
 * every later basis of that chain holds an owned fact.
 *
 * The mark travels with the basis, so a read refuses a marked basis while
 * owned admission is closed without reading any record. Only an open fold
 * (#821, or a test that injects an open gate) can mark a basis; a closed
 * fold refuses an owned attach before it applies it.
 */
export default class ConeOwnedReferenceMark {
  /** The basis holds no owned graph reference fact. */
  static readonly NONE: ConeOwnedReferenceMark = new ConeOwnedReferenceMark({ held: false });
  /** The basis holds at least one owned graph reference fact. */
  static readonly HELD: ConeOwnedReferenceMark = new ConeOwnedReferenceMark({ held: true });

  readonly holdsOwnedFacts: boolean;

  private constructor(state: { readonly held: boolean }) {
    this.holdsOwnedFacts = state.held;
    Object.freeze(this);
  }

  /** The mark after a fold admitted `patch`: held when it was held, or when the patch attaches an owned reference. */
  afterPatch(patch: { readonly ops: ReadonlyArray<object | undefined> }): ConeOwnedReferenceMark {
    if (this.holdsOwnedFacts) {
      return this;
    }
    return patch.ops.some(isOwnedAttach) ? ConeOwnedReferenceMark.HELD : this;
  }
}

function isOwnedAttach(op: object | undefined): boolean {
  return op instanceof ReferenceAttach && op.parts.reference instanceof OwnedGraphReference;
}
