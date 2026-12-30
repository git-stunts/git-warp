import WarpError from '../errors/WarpError.ts';
import type WarpState from '../services/state/WarpState.ts';

/**
 * Whether the history behind a retained materialization holds an owned graph
 * reference fact (#1657). A retained root is the result of an earlier replay,
 * which asked the admission policy of its own host. The mark travels with the
 * root, so a host whose policy is closed refuses a marked root without a read
 * of the history. Ownership facts are grow-only, so the mark of a coordinate
 * does not change.
 */
export default class MaterializationOwnedReferenceMark {
  /** The history holds no owned graph reference fact. */
  static readonly NONE: MaterializationOwnedReferenceMark = new MaterializationOwnedReferenceMark({ held: false });
  /** The history holds at least one owned graph reference fact. */
  static readonly HELD: MaterializationOwnedReferenceMark = new MaterializationOwnedReferenceMark({ held: true });

  readonly holdsOwnedFacts: boolean;

  private constructor(state: { readonly held: boolean }) {
    this.holdsOwnedFacts = state.held;
    Object.freeze(this);
  }

  static of(state: { readonly held: boolean }): MaterializationOwnedReferenceMark {
    return state.held ? MaterializationOwnedReferenceMark.HELD : MaterializationOwnedReferenceMark.NONE;
  }

  /**
   * The mark that a store records with a materialization. A whole state shows
   * its own facts. A materialization without one holds only effects, so its
   * producer must say what it replayed; an absent mark is never read as clean.
   */
  static forRetention(source: {
    readonly replayBasis?: WarpState;
    readonly ownedReferences?: MaterializationOwnedReferenceMark;
  }): MaterializationOwnedReferenceMark {
    if (source.replayBasis !== undefined) {
      return MaterializationOwnedReferenceMark.of({ held: source.replayBasis.references.facts().size > 0 });
    }
    if (!(source.ownedReferences instanceof MaterializationOwnedReferenceMark)) {
      throw new WarpError(
        'A materialization without a replay basis must say whether its history holds an owned reference',
        'E_MATERIALIZATION_STORAGE',
      );
    }
    return source.ownedReferences;
  }
}
