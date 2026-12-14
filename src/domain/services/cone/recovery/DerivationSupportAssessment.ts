import ConeRecordError from '../../../errors/ConeRecordError.ts';
import type ConeFrontier from '../ConeFrontier.ts';
import type CausalClosureWitness from './CausalClosureWitness.ts';
import type { CausalClosureStatus, CausalGap } from './CausalClosureWitness.ts';
import type { DotMembershipDiscrepancy, DotMembershipStatus } from './DotMembershipAssessment.ts';
import type ExactDotMembershipWitness from './ExactDotMembershipWitness.ts';
import type HistoricalVerificationStatus from './HistoricalVerificationStatus.ts';
import type LawCompatibility from './LawCompatibility.ts';
import type VerifiedDerivationRecord from './VerifiedDerivationRecord.ts';
import type WitnessedFrontierDerivation from './WitnessedFrontierDerivation.ts';

/** Obstruction code when all writers are covered but at least one writer tip moved ahead (#1482). */
export const E_DERIVATION_FRONTIER_STALE = 'E_DERIVATION_FRONTIER_STALE';

/** Obstruction code when two derivations share law and frontier yet disagree on root or marks (#1482). */
export const E_DERIVATION_ROOT_DIVERGENCE = 'E_DERIVATION_ROOT_DIVERGENCE';

/** Combined validity of a derivation under its intrinsic verification and the requested law (#1482). */
export type DerivationValidity = 'verified' | 'refused';

/** Completeness of a derivation's covered frontier relative to the target frontier or live tips (#1482). */
export type DerivationCompleteness =
  | 'complete'
  | 'incomplete-uncovered-writers'
  | 'incomplete-stale-writers'
  | 'incomplete-removed-writers';

/** Relationship of a derivation's frontier to live writer tips across sampling and delivery (#1482). */
export type DerivationCurrency = 'current' | 'sample-stale' | 'historical' | 'unestablished';

/** Disagreement classification against required laws, live topology, or a peer derivation (#1482). */
export type DerivationDisagreement =
  | 'none'
  | 'incompatible-law'
  | 'divergent-frontier'
  | 'incompatible-root';

/** One covered writer whose target tip differs from the derivation's folded position (#1482). */
export type StaleWriterCoverage = Readonly<{
  readonly writer: string;
  readonly coveredSha: string;
  readonly observedSha: string;
}>;

/** Derivation record or witnessed derivation bundle accepted by support evaluation (#1482). */
export type SupportSubject = WitnessedFrontierDerivation | VerifiedDerivationRecord;

/** Options controlling support evaluation against laws, frontiers, post-delivery tips, peers, or witnesses (#1482). */
export type SupportAssessmentOptions = Readonly<{
  readonly requiredAdmissionLaw?: string;
  readonly requiredDerivationLaw?: string;
  readonly compareWith?: SupportSubject;
  readonly targetFrontier?: ReadonlyMap<string, string> | ConeFrontier;
  readonly liveTipsAfter?: ReadonlyMap<string, string>;
  readonly historicalVerification?: HistoricalVerificationStatus;
  readonly causalClosure?: CausalClosureWitness;
  readonly dotMembership?: ExactDotMembershipWitness;
}>;

/**
 * Evaluates whether a frontier-relative derivation supports current reads,
 * historical reads at a pinned frontier, absence proofs, and full entity scans
 * across six orthogonal zero-I/O dimensions (#1482).
 */
export default class DerivationSupportAssessment {
  declare readonly historicalVerification: HistoricalVerificationStatus;
  declare readonly lawCompatibility: LawCompatibility;
  declare readonly lawMatch: boolean;
  declare readonly validity: DerivationValidity;
  declare readonly causalClosure: CausalClosureStatus;
  declare readonly causalGaps: readonly CausalGap[];
  declare readonly dotMembership: DotMembershipStatus;
  declare readonly dotDiscrepancies: readonly DotMembershipDiscrepancy[];
  declare readonly coveredWriters: readonly string[];
  declare readonly uncoveredWriters: readonly string[];
  declare readonly staleWriters: readonly StaleWriterCoverage[];
  declare readonly removedWriters: readonly string[];
  declare readonly completeness: DerivationCompleteness;
  declare readonly currency: DerivationCurrency;
  declare readonly disagreement: DerivationDisagreement;
  declare readonly obstructionCode: string | null;
  declare readonly supportsCurrentRead: boolean;
  declare readonly blocksAbsenceProof: boolean;
  declare readonly blocksEntityScan: boolean;

  private constructor() {
    Object.freeze(this);
  }

  /** Computes the independent zero-I/O support assessment for `subject` against `liveTips` (or `null` offline). */
  static for(
    _subject: SupportSubject,
    _liveTips: ReadonlyMap<string, string> | null,
    _options?: SupportAssessmentOptions,
  ): DerivationSupportAssessment {
    throw new ConeRecordError('DerivationSupportAssessment.for is not yet implemented');
  }

  /** True iff this derivation is historically sound and matches `frontier` exactly. */
  supportsHistoricalReadAt(_frontier: ConeFrontier | ReadonlyMap<string, string>): boolean {
    throw new ConeRecordError('DerivationSupportAssessment.supportsHistoricalReadAt is not yet implemented');
  }
}

/** Named entry point matching `Support.for(subject, liveTips, options)` (#1482). */
export const Support = Object.freeze({
  for: (
    subject: SupportSubject,
    liveTips: ReadonlyMap<string, string> | null,
    options?: SupportAssessmentOptions,
  ): DerivationSupportAssessment => DerivationSupportAssessment.for(subject, liveTips, options),
});
