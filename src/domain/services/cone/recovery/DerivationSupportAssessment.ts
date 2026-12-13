import ConeRecordError from '../../../errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../errors/DerivedBasisRebuildRequiredError.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../state/DerivedBasisAdmissionEpoch.ts';
import ConeFrontier from '../ConeFrontier.ts';
import type { CausalClosureStatus, CausalGap } from './CausalClosureWitness.ts';
import {
  assessDotMembership,
  E_DERIVATION_DOT_MISSING_EVIDENCE,
  E_DERIVATION_DOT_REFUTED,
  type DotDiscrepancyClassification,
  type DotMembershipDiscrepancy,
  type DotMembershipStatus,
} from './DotMembershipAssessment.ts';
import { E_DERIVATION_DOT_UNWITNESSED } from './ExactDotMembershipWitness.ts';
import VerifiedDerivationHologram, { type VerificationStatus } from './VerifiedDerivationHologram.ts';

export {
  E_DERIVATION_DOT_MISSING_EVIDENCE,
  E_DERIVATION_DOT_REFUTED,
  E_DERIVATION_DOT_UNWITNESSED,
  type DotDiscrepancyClassification,
  type DotMembershipDiscrepancy,
  type DotMembershipStatus,
};

/** Obstruction code when a derivation's law does not match the required law. */
export const E_DERIVATION_INCOMPATIBLE_LAW = 'E_DERIVATION_INCOMPATIBLE_LAW';

/** Obstruction code when all writers are covered but at least one writer tip moved ahead. */
export const E_DERIVATION_FRONTIER_STALE = 'E_DERIVATION_FRONTIER_STALE';

/** Obstruction code when two derivations share law and frontier yet disagree on root or marks. */
export const E_DERIVATION_ROOT_DIVERGENCE = 'E_DERIVATION_ROOT_DIVERGENCE';

/** Obstruction code when a derivation's folded cut is missing a declared causal prerequisite. */
export const E_DERIVATION_CAUSAL_GAP = 'E_DERIVATION_CAUSAL_GAP';

/** Obstruction code when a derivation carries no genesis-to-frontier causal closure witness. */
export const E_DERIVATION_CAUSAL_UNWITNESSED = 'E_DERIVATION_CAUSAL_UNWITNESSED';

/** Combined validity of a derivation under its intrinsic verification and the requested law. */
export type DerivationValidity = 'verified' | 'refused';

/** Whether the hologram's admission and derivation laws match the caller's required laws. */
export type LawCompatibility =
  | 'compatible'
  | 'incompatible-admission-law'
  | 'incompatible-derivation-law';

/** Completeness of a derivation's covered frontier relative to the target frontier or live tips. */
export type DerivationCompleteness =
  | 'complete'
  | 'incomplete-uncovered-writers'
  | 'incomplete-stale-writers'
  | 'incomplete-removed-writers';

/** Relationship of a derivation's frontier to live writer tips across sampling and delivery. */
export type DerivationCurrency = 'current' | 'sample-stale' | 'historical' | 'unestablished';

/** Disagreement classification against required laws, live topology, or a peer derivation. */
export type DerivationDisagreement =
  | 'none'
  | 'incompatible-law'
  | 'divergent-frontier'
  | 'incompatible-root';

/** One covered writer whose target tip differs from the hologram's folded position. */
export type StaleWriterCoverage = Readonly<{
  readonly writer: string;
  readonly coveredSha: string;
  readonly observedSha: string;
}>;

/** Options controlling support evaluation against laws, frontiers, post-delivery tips, or peers. */
export type SupportAssessmentOptions = Readonly<{
  readonly requiredLaw?: string;
  readonly requiredDerivationLaw?: string;
  readonly compareWith?: VerifiedDerivationHologram;
  readonly targetFrontier?: ReadonlyMap<string, string> | ConeFrontier;
  readonly liveTipsAfter?: ReadonlyMap<string, string>;
}>;

type CoveragePartition = Readonly<{
  readonly coveredWriters: readonly string[];
  readonly uncoveredWriters: readonly string[];
  readonly staleWriters: readonly StaleWriterCoverage[];
  readonly removedWriters: readonly string[];
  readonly completeness: DerivationCompleteness;
}>;

type OperationalSupport = Readonly<{
  readonly supportsCurrentRead: boolean;
  readonly blocksAbsenceProof: boolean;
  readonly blocksEntityScan: boolean;
}>;

type SupportPrerequisites = Readonly<{
  readonly historicalVerification: VerificationStatus;
  readonly lawMatch: boolean;
  readonly causalClosure: CausalClosureStatus;
  readonly dotMembership: DotMembershipStatus;
  readonly completeness: DerivationCompleteness;
  readonly currency: DerivationCurrency;
  readonly disagreement: DerivationDisagreement;
}>;

type AssessmentFields = CoveragePartition & OperationalSupport & SupportPrerequisites & Readonly<{
  readonly frontier: ConeFrontier;
  readonly lawCompatibility: LawCompatibility;
  readonly validity: DerivationValidity;
  readonly causalGaps: readonly CausalGap[];
  readonly dotDiscrepancies: readonly DotMembershipDiscrepancy[];
  readonly obstructionCode: string | null;
}>;

/**
 * Evaluates whether a frontier-relative `VerifiedDerivationHologram` supports
 * current reads, historical reads at a pinned frontier, absence proofs, and
 * full entity scans while keeping historical verification, law compatibility,
 * causal closure, exact per-OR-Set dot membership, completeness, currency, and
 * root agreement independent.
 */
export default class DerivationSupportAssessment {
  readonly #frontier: ConeFrontier;
  readonly historicalVerification: VerificationStatus;
  readonly lawCompatibility: LawCompatibility;
  readonly lawMatch: boolean;
  readonly validity: DerivationValidity;
  readonly causalClosure: CausalClosureStatus;
  readonly causalGaps: readonly CausalGap[];
  readonly dotMembership: DotMembershipStatus;
  readonly dotDiscrepancies: readonly DotMembershipDiscrepancy[];
  readonly coveredWriters: readonly string[];
  readonly uncoveredWriters: readonly string[];
  readonly staleWriters: readonly StaleWriterCoverage[];
  readonly removedWriters: readonly string[];
  readonly completeness: DerivationCompleteness;
  readonly currency: DerivationCurrency;
  readonly disagreement: DerivationDisagreement;
  readonly obstructionCode: string | null;
  readonly supportsCurrentRead: boolean;
  readonly blocksAbsenceProof: boolean;
  readonly blocksEntityScan: boolean;

  private constructor(fields: AssessmentFields) {
    this.#frontier = fields.frontier;
    this.historicalVerification = fields.historicalVerification;
    this.lawCompatibility = fields.lawCompatibility;
    this.lawMatch = fields.lawMatch;
    this.validity = fields.validity;
    this.causalClosure = fields.causalClosure;
    this.causalGaps = fields.causalGaps;
    this.dotMembership = fields.dotMembership;
    this.dotDiscrepancies = fields.dotDiscrepancies;
    this.coveredWriters = fields.coveredWriters;
    this.uncoveredWriters = fields.uncoveredWriters;
    this.staleWriters = fields.staleWriters;
    this.removedWriters = fields.removedWriters;
    this.completeness = fields.completeness;
    this.currency = fields.currency;
    this.disagreement = fields.disagreement;
    this.obstructionCode = fields.obstructionCode;
    this.supportsCurrentRead = fields.supportsCurrentRead;
    this.blocksAbsenceProof = fields.blocksAbsenceProof;
    this.blocksEntityScan = fields.blocksEntityScan;
    Object.freeze(this);
  }

  /** Computes the independent support assessment for `hologram` against `liveTips` (or `null` offline). */
  static for(
    hologram: VerifiedDerivationHologram,
    liveTips: ReadonlyMap<string, string> | null,
    options?: SupportAssessmentOptions,
  ): DerivationSupportAssessment {
    requireHologram(hologram);
    return new DerivationSupportAssessment(buildAssessmentFields(hologram, liveTips, options));
  }

  /** True iff this hologram is verified, law-compatible, causally closed, dot-verified, non-equivocating, and equals `frontier`. */
  supportsHistoricalReadAt(frontier: ConeFrontier): boolean {
    if (!(frontier instanceof ConeFrontier)) {
      throw new ConeRecordError('Historical read check requires a ConeFrontier');
    }
    return this.#isHistoricallySound() && this.#frontier.equals(frontier);
  }

  #isHistoricallySound(): boolean {
    return this.historicalVerification === 'verified'
      && this.lawMatch
      && this.causalClosure === 'closed'
      && this.dotMembership === 'verified'
      && this.disagreement !== 'incompatible-root';
  }
}

function buildAssessmentFields(
  hologram: VerifiedDerivationHologram,
  liveTips: ReadonlyMap<string, string> | null,
  options: SupportAssessmentOptions | undefined,
): AssessmentFields {
  const lawCompatibility = assessLawCompatibility(hologram, options);
  const lawMatch = lawCompatibility === 'compatible';
  const coverage = partitionCoverage(hologram.frontier, resolveCoverageTarget(hologram.frontier, liveTips, options));
  const dots = assessDotMembership(hologram, liveTips);
  const prerequisites: SupportPrerequisites = {
    historicalVerification: hologram.verificationStatus,
    lawMatch,
    causalClosure: hologram.causalClosure.status,
    dotMembership: dots.status,
    completeness: coverage.completeness,
    currency: assessCurrency(hologram.frontier, liveTips, options?.liveTipsAfter),
    disagreement: classifyDisagreement(hologram, { lawMatch, coverage, compareWith: options?.compareWith }),
  };
  return {
    frontier: hologram.frontier,
    ...prerequisites,
    lawCompatibility,
    validity: hologram.verificationStatus === 'verified' && lawMatch ? 'verified' : 'refused',
    causalGaps: hologram.causalClosure.gaps,
    dotDiscrepancies: dots.discrepancies,
    ...coverage,
    obstructionCode: computeObstructionCode(prerequisites),
    ...computeOperationalSupport(prerequisites),
  };
}

/** Named entry point matching the spike's `Support.for(hologram, liveTips, options)` notation. */
export const Support = Object.freeze({
  for: (
    hologram: VerifiedDerivationHologram,
    liveTips: ReadonlyMap<string, string> | null,
    options?: SupportAssessmentOptions,
  ): DerivationSupportAssessment => DerivationSupportAssessment.for(hologram, liveTips, options),
});

function requireHologram(hologram: VerifiedDerivationHologram): void {
  if (!(hologram instanceof VerifiedDerivationHologram)) {
    throw new ConeRecordError('Support assessment requires a VerifiedDerivationHologram');
  }
}

function assessLawCompatibility(
  hologram: VerifiedDerivationHologram,
  options: SupportAssessmentOptions | undefined,
): LawCompatibility {
  if (!matchesAdmissionLaw(hologram, options?.requiredLaw)) {
    return 'incompatible-admission-law';
  }
  return matchesDerivationLaw(hologram, options?.requiredDerivationLaw)
    ? 'compatible'
    : 'incompatible-derivation-law';
}

function matchesAdmissionLaw(hologram: VerifiedDerivationHologram, required: string | undefined): boolean {
  return hologram.admissionLaw === (required ?? DERIVED_BASIS_ADMISSION_EPOCH);
}

function matchesDerivationLaw(hologram: VerifiedDerivationHologram, required: string | undefined): boolean {
  return required === undefined || hologram.derivationLaw === required;
}

function resolveCoverageTarget(
  frontier: ConeFrontier,
  liveTips: ReadonlyMap<string, string> | null,
  options: SupportAssessmentOptions | undefined,
): ReadonlyMap<string, string> {
  if (options?.targetFrontier !== undefined) {
    return toTipsMap(options.targetFrontier);
  }
  return liveTips ?? toTipsMap(frontier);
}

function toTipsMap(source: ReadonlyMap<string, string> | ConeFrontier): ReadonlyMap<string, string> {
  if (source instanceof ConeFrontier) {
    return new Map(source.entries().map(([writer, position]) => [writer, position.sha]));
  }
  return source;
}

function assessCurrency(
  frontier: ConeFrontier,
  liveTips: ReadonlyMap<string, string> | null,
  liveTipsAfter: ReadonlyMap<string, string> | undefined,
): DerivationCurrency {
  if (liveTips === null) {
    return 'unestablished';
  }
  if (!frontierMatchesTips(frontier, liveTips)) {
    return 'historical';
  }
  if (liveTipsAfter !== undefined && !frontierMatchesTips(frontier, liveTipsAfter)) {
    return 'sample-stale';
  }
  return 'current';
}

function frontierMatchesTips(frontier: ConeFrontier, tips: ReadonlyMap<string, string>): boolean {
  const entries = frontier.entries();
  return entries.length === tips.size
    && entries.every(([writer, position]) => tips.get(writer) === position.sha);
}

function computeOperationalSupport(state: SupportPrerequisites): OperationalSupport {
  const currentReady = isSoundBasis(state) && isCurrentComplete(state);
  return {
    supportsCurrentRead: currentReady,
    blocksAbsenceProof: !currentReady,
    blocksEntityScan: !currentReady,
  };
}

function isSoundBasis(state: SupportPrerequisites): boolean {
  return state.historicalVerification === 'verified'
    && state.lawMatch
    && state.causalClosure === 'closed'
    && state.dotMembership === 'verified';
}

function isCurrentComplete(state: SupportPrerequisites): boolean {
  return state.completeness === 'complete'
    && state.currency === 'current'
    && state.disagreement === 'none';
}

function partitionCoverage(
  frontier: ConeFrontier,
  targetTips: ReadonlyMap<string, string>,
): CoveragePartition {
  const coveredWriters: string[] = [];
  const staleWriters: StaleWriterCoverage[] = [];
  const removedWriters: string[] = [];
  for (const [writer, position] of frontier.entries()) {
    coveredWriters.push(writer);
    classifyCoveredWriter(writer, position.sha, { targetTips, staleWriters, removedWriters });
  }
  const uncoveredWriters = [...targetTips.keys()]
    .filter((writer) => frontier.position(writer) === null)
    .sort(compareStrings);
  const completeness = classifyCompleteness(removedWriters, uncoveredWriters, staleWriters);
  return {
    coveredWriters: Object.freeze(coveredWriters),
    uncoveredWriters: Object.freeze(uncoveredWriters),
    staleWriters: Object.freeze(staleWriters),
    removedWriters: Object.freeze(removedWriters),
    completeness,
  };
}

function classifyCoveredWriter(
  writer: string,
  coveredSha: string,
  state: {
    readonly targetTips: ReadonlyMap<string, string>;
    readonly staleWriters: StaleWriterCoverage[];
    readonly removedWriters: string[];
  },
): void {
  const observedSha = state.targetTips.get(writer);
  if (observedSha === undefined) {
    state.removedWriters.push(writer);
    return;
  }
  if (observedSha !== coveredSha) {
    state.staleWriters.push(Object.freeze({ writer, coveredSha, observedSha }));
  }
}

function classifyCompleteness(
  removedWriters: readonly string[],
  uncoveredWriters: readonly string[],
  staleWriters: readonly StaleWriterCoverage[],
): DerivationCompleteness {
  if (removedWriters.length > 0) {
    return 'incomplete-removed-writers';
  }
  if (uncoveredWriters.length > 0) {
    return 'incomplete-uncovered-writers';
  }
  if (staleWriters.length > 0) {
    return 'incomplete-stale-writers';
  }
  return 'complete';
}

function classifyDisagreement(
  hologram: VerifiedDerivationHologram,
  state: {
    readonly lawMatch: boolean;
    readonly coverage: CoveragePartition;
    readonly compareWith: VerifiedDerivationHologram | undefined;
  },
): DerivationDisagreement {
  if (!state.lawMatch) {
    return 'incompatible-law';
  }
  const peerDisagreement = classifyPeerDisagreement(hologram, state.compareWith);
  if (peerDisagreement !== 'none') {
    return peerDisagreement;
  }
  return state.coverage.removedWriters.length > 0 ? 'divergent-frontier' : 'none';
}

function classifyPeerDisagreement(
  hologram: VerifiedDerivationHologram,
  peer: VerifiedDerivationHologram | undefined,
): DerivationDisagreement {
  if (peer === undefined) {
    return 'none';
  }
  if (!sameLaw(hologram, peer)) {
    return 'incompatible-law';
  }
  return comparePeerSameLaw(hologram, peer);
}

function sameLaw(left: VerifiedDerivationHologram, right: VerifiedDerivationHologram): boolean {
  return left.admissionLaw === right.admissionLaw && left.derivationLaw === right.derivationLaw;
}

function comparePeerSameLaw(
  hologram: VerifiedDerivationHologram,
  peer: VerifiedDerivationHologram,
): DerivationDisagreement {
  if (!peer.frontier.equals(hologram.frontier)) {
    return 'divergent-frontier';
  }
  return sameDerivedRoot(hologram, peer) ? 'none' : 'incompatible-root';
}

function sameDerivedRoot(left: VerifiedDerivationHologram, right: VerifiedDerivationHologram): boolean {
  return left.root.equals(right.root) && left.basis.ownedReferences === right.basis.ownedReferences;
}

function computeObstructionCode(state: SupportPrerequisites): string | null {
  return basisObstructionCode(state)
    ?? causalObstructionCode(state.causalClosure)
    ?? dotMembershipObstructionCode(state.dotMembership)
    ?? coverageObstructionCode(state.completeness, state.currency);
}

function basisObstructionCode(state: SupportPrerequisites): string | null {
  if (state.disagreement === 'incompatible-root') {
    return E_DERIVATION_ROOT_DIVERGENCE;
  }
  if (!state.lawMatch) {
    return E_DERIVATION_INCOMPATIBLE_LAW;
  }
  return state.historicalVerification === 'verified' ? null : DerivedBasisRebuildRequiredError.CODE;
}

function causalObstructionCode(causalClosure: CausalClosureStatus): string | null {
  if (causalClosure === 'torn-causal-gap') {
    return E_DERIVATION_CAUSAL_GAP;
  }
  return causalClosure === 'unwitnessed' ? E_DERIVATION_CAUSAL_UNWITNESSED : null;
}

function dotMembershipObstructionCode(dotMembership: DotMembershipStatus): string | null {
  if (dotMembership === 'positively-refuted') {
    return E_DERIVATION_DOT_REFUTED;
  }
  if (dotMembership === 'missing-evidence') {
    return E_DERIVATION_DOT_MISSING_EVIDENCE;
  }
  return dotMembership === 'unwitnessed' ? E_DERIVATION_DOT_UNWITNESSED : null;
}

function coverageObstructionCode(
  completeness: DerivationCompleteness,
  currency: DerivationCurrency,
): string | null {
  if (completeness === 'incomplete-removed-writers' || completeness === 'incomplete-uncovered-writers') {
    return DerivedBasisRebuildRequiredError.CODE;
  }
  if (completeness === 'incomplete-stale-writers' || currency === 'sample-stale') {
    return E_DERIVATION_FRONTIER_STALE;
  }
  return null;
}
