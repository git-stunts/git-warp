import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import type { ConeDotSet } from '../ConeRecordKey.ts';
import type ConeRoot from '../ConeRoot.ts';

/** Error code raised when extending a derivation without an exact dot-membership witness. */
export const E_DERIVATION_DOT_UNWITNESSED = 'E_DERIVATION_DOT_UNWITNESSED';

/** Intrinsic witness status for explicit dot observations against `ConeDotPage.owners`. */
export type ExactDotMembershipState = 'verified' | 'unresolved' | 'unwitnessed';

/** Target OR-Set(s) where an observed dot must be historically owned. */
export type DotObservationTarget =
  | Readonly<{ readonly kind: 'set'; readonly set: ConeDotSet }>
  | Readonly<{ readonly kind: 'owner-closure'; readonly sets: readonly ConeDotSet[] }>;

/** Intrinsic classification of an unresolved dot observation inside the folded trie. */
export type UnresolvedDotIntrinsicFinding = 'absent-in-cut' | 'wrong-or-set';

/** One explicit dot observation whose required OR-Set has no historical owner in the cut. */
export type UnresolvedDotClaim = Readonly<{
  readonly patchSha: string;
  readonly patchWriter: string;
  readonly writer: string;
  readonly counter: number;
  readonly target: DotObservationTarget;
  readonly intrinsicFinding: UnresolvedDotIntrinsicFinding;
  readonly witnessedInSet: ConeDotSet | null;
}>;

/**
 * Immutable witness of exact per-OR-Set historical dot membership backed by
 * persisted `ConeDotPage.owners` in the folded `ConeRoot` (#1481).
 */
export default class ExactDotMembershipWitness {
  readonly status: ExactDotMembershipState;
  readonly unresolvedClaims: readonly UnresolvedDotClaim[];
  readonly pagesRead: number;

  private constructor(status: ExactDotMembershipState) {
    this.status = status;
    this.unresolvedClaims = Object.freeze([]);
    this.pagesRead = 0;
    Object.freeze(this);
  }

  /** Fail-closed witness used when a derivation is constructed without dot-page verification. */
  static unwitnessed(): ExactDotMembershipWitness {
    return new ExactDotMembershipWitness('unwitnessed');
  }

  /** Verifies all explicit dot observations in `entries` against `ConeDotPage.owners` at `root`. */
  static async fromGenesis(
    _entries: readonly PatchEntry[],
    _store: ConeRecordStorePort,
    _root: ConeRoot,
  ): Promise<ExactDotMembershipWitness> {
    return await Promise.resolve(ExactDotMembershipWitness.unwitnessed());
  }

  /** Re-evaluates prior unresolved claims plus delta `entries` against `root`. */
  async extended(
    _entries: readonly PatchEntry[],
    _store: ConeRecordStorePort,
    _root: ConeRoot,
  ): Promise<ExactDotMembershipWitness> {
    return await Promise.reject(new ConeRecordError('ExactDotMembershipWitness.extended is not implemented yet', {
      code: E_DERIVATION_DOT_UNWITNESSED,
    }));
  }
}
