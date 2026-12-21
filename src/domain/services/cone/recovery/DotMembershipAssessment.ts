import ConeRecordError from '../../../errors/ConeRecordError.ts';
import ConeFrontier from '../ConeFrontier.ts';
import type { ConeDotSet } from '../ConeRecordKey.ts';
import CausalClosureWitness from './CausalClosureWitness.ts';
import ExactDotMembershipWitness, { E_DERIVATION_DOT_UNWITNESSED } from './ExactDotMembershipWitness.ts';
import type UnresolvedDotClaim from './UnresolvedDotClaim.ts';

/** Obstruction code when an explicit dot observation is positively refuted. */
export const E_DERIVATION_DOT_REFUTED = 'E_DERIVATION_DOT_REFUTED';

/** Obstruction code when an explicit dot observation lacks historical minting evidence in the cut. */
export const E_DERIVATION_DOT_MISSING_EVIDENCE = 'E_DERIVATION_DOT_MISSING_EVIDENCE';

/** Aggregate status of exact per-OR-Set dot membership. */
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
  readonly target: UnresolvedDotClaim['target'];
  readonly classification: DotDiscrepancyClassification;
  readonly witnessedInSet: ConeDotSet | null;
}>;

/** Input required to assess exact per-OR-Set dot membership against optional live writer tips. */
export type DotMembershipAssessmentInput = Readonly<{
  readonly frontier: ConeFrontier;
  readonly causalClosure: CausalClosureWitness;
  readonly dotMembership: ExactDotMembershipWitness;
  readonly liveTips: ReadonlyMap<string, string> | null;
}>;

const OBSTRUCTION_CODES: Readonly<Record<DotMembershipStatus, string | null>> = Object.freeze({
  verified: null,
  'positively-refuted': E_DERIVATION_DOT_REFUTED,
  'missing-evidence': E_DERIVATION_DOT_MISSING_EVIDENCE,
  unwitnessed: E_DERIVATION_DOT_UNWITNESSED,
});

/**
 * Immutable epistemic assessment classifying unresolved dot observations into
 * `missing-evidence` versus `positively-refuted` (`refuted-wrong-or-set` or
 * `refuted-never-minted`) without mutating operation admission semantics (#1481).
 */
export default class DotMembershipAssessment {
  readonly status: DotMembershipStatus;
  readonly discrepancies: readonly DotMembershipDiscrepancy[];

  private constructor(status: DotMembershipStatus, discrepancies: readonly DotMembershipDiscrepancy[]) {
    this.status = status;
    this.discrepancies = discrepancies;
    Object.freeze(this);
  }

  /** True when every explicit dot observation in the cut is historically verified. */
  get isVerified(): boolean {
    return this.status === 'verified';
  }

  /** Obstruction code for non-verified assessments, or null when verified. */
  get obstructionCode(): string | null {
    return OBSTRUCTION_CODES[this.status];
  }

  /** Evaluates `dotMembership` against `frontier`, `causalClosure`, and optional `liveTips`. */
  static evaluate(input: DotMembershipAssessmentInput): DotMembershipAssessment {
    requireAssessmentInput(input);
    if (input.dotMembership.status === 'unwitnessed') {
      return new DotMembershipAssessment('unwitnessed', Object.freeze([]));
    }
    const discrepancies = input.dotMembership.unresolvedClaims.map((claim) =>
      classifyClaim(input, claim),
    );
    return new DotMembershipAssessment(summarizeStatus(discrepancies), Object.freeze(discrepancies));
  }
}

function requireAssessmentInput(input: DotMembershipAssessmentInput): void {
  requireInstance(input.frontier instanceof ConeFrontier, 'frontier', 'ConeFrontier');
  requireInstance(input.causalClosure instanceof CausalClosureWitness, 'causalClosure', 'CausalClosureWitness');
  requireInstance(input.dotMembership instanceof ExactDotMembershipWitness, 'dotMembership', 'ExactDotMembershipWitness');
}

function requireInstance(valid: boolean, field: string, expected: string): void {
  if (!valid) {
    throw new ConeRecordError(`DotMembershipAssessment requires ${field} to be a ${expected}`, {
      code: 'E_CONE_RECORD_CORRUPT',
      context: { field, expected },
    });
  }
}

function classifyClaim(
  input: DotMembershipAssessmentInput,
  claim: UnresolvedDotClaim,
): DotMembershipDiscrepancy {
  return Object.freeze({
    patchSha: claim.patchSha,
    patchWriter: claim.patchWriter,
    writer: claim.writer,
    counter: claim.counter,
    target: claim.target,
    classification: classifyUnresolved(input, claim),
    witnessedInSet: claim.witnessedInSet,
  });
}

function classifyUnresolved(
  input: DotMembershipAssessmentInput,
  claim: UnresolvedDotClaim,
): DotDiscrepancyClassification {
  if (claim.intrinsicFinding === 'wrong-or-set') {
    return 'refuted-wrong-or-set';
  }
  return isRefutedNeverMinted(input, claim)
    ? 'refuted-never-minted'
    : 'missing-evidence';
}

function isRefutedNeverMinted(
  input: DotMembershipAssessmentInput,
  claim: UnresolvedDotClaim,
): boolean {
  const pos = input.frontier.position(claim.writer);
  if (pos === null || input.liveTips === null || input.liveTips.get(claim.writer) !== pos.sha) {
    return false;
  }
  const coveredClock = input.causalClosure.witnessedClockCounters.get(claim.writer) ?? 0;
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
