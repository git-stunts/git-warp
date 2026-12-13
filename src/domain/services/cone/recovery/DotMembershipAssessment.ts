import type { ConeDotSet } from '../ConeRecordKey.ts';
import type {
  DotObservationTarget,
  UnresolvedDotClaim,
} from './ExactDotMembershipWitness.ts';
import type VerifiedDerivationHologram from './VerifiedDerivationHologram.ts';

/** Obstruction code when an explicit dot observation is positively refuted. */
export const E_DERIVATION_DOT_REFUTED = 'E_DERIVATION_DOT_REFUTED';

/** Obstruction code when an explicit dot observation lacks historical minting evidence in the cut. */
export const E_DERIVATION_DOT_MISSING_EVIDENCE = 'E_DERIVATION_DOT_MISSING_EVIDENCE';

/** Aggregate status of exact per-OR-Set dot membership under `Support.for()`. */
export type DotMembershipStatus =
  | 'verified'
  | 'missing-evidence'
  | 'positively-refuted'
  | 'unwitnessed';

/** Epistemic classification of one unresolved explicit dot observation. */
export type DotDiscrepancyClassification =
  | 'missing-evidence'
  | 'refuted-never-minted'
  | 'refuted-wrong-or-set';

/** Classified discrepancy for an explicit dot observation whose required OR-Set lacks an owner. */
export type DotMembershipDiscrepancy = Readonly<{
  readonly patchSha: string;
  readonly patchWriter: string;
  readonly writer: string;
  readonly counter: number;
  readonly target: DotObservationTarget;
  readonly classification: DotDiscrepancyClassification;
  readonly witnessedInSet: ConeDotSet | null;
}>;

/** Result of evaluating exact per-OR-Set dot membership against optional live writer tips. */
export type DotMembershipAssessment = Readonly<{
  readonly status: DotMembershipStatus;
  readonly discrepancies: readonly DotMembershipDiscrepancy[];
}>;

/**
 * Classifies unresolved dot observations into `missing-evidence` versus
 * `positively-refuted` (`refuted-wrong-or-set` or `refuted-never-minted`),
 * without mutating operation admission semantics.
 */
export function assessDotMembership(
  hologram: VerifiedDerivationHologram,
  liveTips: ReadonlyMap<string, string> | null,
): DotMembershipAssessment {
  if (hologram.dotMembership.status === 'unwitnessed') {
    return Object.freeze({ status: 'unwitnessed', discrepancies: Object.freeze([]) });
  }
  const discrepancies = hologram.dotMembership.unresolvedClaims.map((claim) =>
    classifyClaim(hologram, liveTips, claim),
  );
  return Object.freeze({
    status: summarizeStatus(discrepancies),
    discrepancies: Object.freeze(discrepancies),
  });
}

function classifyClaim(
  hologram: VerifiedDerivationHologram,
  liveTips: ReadonlyMap<string, string> | null,
  claim: UnresolvedDotClaim,
): DotMembershipDiscrepancy {
  const classification = classifyUnresolved(hologram, liveTips, claim);
  return Object.freeze({
    patchSha: claim.patchSha,
    patchWriter: claim.patchWriter,
    writer: claim.writer,
    counter: claim.counter,
    target: claim.target,
    classification,
    witnessedInSet: claim.witnessedInSet,
  });
}

function classifyUnresolved(
  hologram: VerifiedDerivationHologram,
  liveTips: ReadonlyMap<string, string> | null,
  claim: UnresolvedDotClaim,
): DotDiscrepancyClassification {
  if (claim.intrinsicFinding === 'wrong-or-set') {
    return 'refuted-wrong-or-set';
  }
  return isRefutedNeverMinted(hologram, liveTips, claim)
    ? 'refuted-never-minted'
    : 'missing-evidence';
}

function isRefutedNeverMinted(
  hologram: VerifiedDerivationHologram,
  liveTips: ReadonlyMap<string, string> | null,
  claim: UnresolvedDotClaim,
): boolean {
  const pos = hologram.frontier.position(claim.writer);
  if (pos === null || liveTips === null || liveTips.get(claim.writer) !== pos.sha) {
    return false;
  }
  const coveredClock = hologram.causalClosure.witnessedClockCounters.get(claim.writer) ?? 0;
  return claim.counter <= coveredClock;
}

function summarizeStatus(discrepancies: readonly DotMembershipDiscrepancy[]): DotMembershipStatus {
  if (discrepancies.length === 0) {
    return 'verified';
  }
  return discrepancies.some((item) => item.classification !== 'missing-evidence')
    ? 'positively-refuted'
    : 'missing-evidence';
}
