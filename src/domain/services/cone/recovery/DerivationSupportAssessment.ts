import ConeRecordError from '../../../errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../errors/DerivedBasisRebuildRequiredError.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import ConeFrontier from '../ConeFrontier.ts';
import CausalClosureWitness, { type CausalClosureStatus, type CausalGap } from './CausalClosureWitness.ts';
import DotMembershipAssessment, { type DotMembershipDiscrepancy, type DotMembershipStatus } from './DotMembershipAssessment.ts';
import ExactDotMembershipWitness from './ExactDotMembershipWitness.ts';
import HistoricalVerificationStatus from './HistoricalVerificationStatus.ts';
import LawCompatibility, { type LawCompatibilityRequirements, type LawSupportEvaluation } from './LawCompatibility.ts';
import VerifiedDerivationRecord from './VerifiedDerivationRecord.ts';
import WitnessedFrontierDerivation from './WitnessedFrontierDerivation.ts';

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
export type DerivationDisagreement = 'none' | 'incompatible-law' | 'divergent-frontier' | 'incompatible-root';
/** One covered writer whose target tip differs from the derivation's folded position (#1482). */
export type StaleWriterCoverage = Readonly<{ readonly writer: string; readonly coveredSha: string; readonly observedSha: string }>;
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

type ResolvedSubject = Readonly<{
  readonly derivation: VerifiedDerivationRecord;
  readonly historicalVerification: HistoricalVerificationStatus;
  readonly causalClosure: CausalClosureWitness;
  readonly dotMembership: ExactDotMembershipWitness;
}>;
type CoveragePartition = Readonly<{
  readonly coveredWriters: readonly string[];
  readonly uncoveredWriters: readonly string[];
  readonly staleWriters: readonly StaleWriterCoverage[];
  readonly removedWriters: readonly string[];
  readonly completeness: DerivationCompleteness;
}>;
type EvaluatedDimensions = Readonly<{
  readonly lawCompatibility: LawCompatibility;
  readonly lawSupport: LawSupportEvaluation;
  readonly dotAssessment: DotMembershipAssessment;
  readonly coverage: CoveragePartition;
  readonly currency: DerivationCurrency;
  readonly disagreement: DerivationDisagreement;
}>;
type AssessmentFields = CoveragePartition & Readonly<{
  readonly frontier: ConeFrontier;
  readonly historicalVerification: HistoricalVerificationStatus;
  readonly lawCompatibility: LawCompatibility;
  readonly lawMatch: boolean;
  readonly validity: DerivationValidity;
  readonly causalClosure: CausalClosureStatus;
  readonly causalGaps: readonly CausalGap[];
  readonly dotMembership: DotMembershipStatus;
  readonly dotDiscrepancies: readonly DotMembershipDiscrepancy[];
  readonly currency: DerivationCurrency;
  readonly disagreement: DerivationDisagreement;
  readonly obstructionCode: string | null;
  readonly historicallySound: boolean;
  readonly supportsCurrentRead: boolean;
  readonly blocksAbsenceProof: boolean;
  readonly blocksEntityScan: boolean;
}>;

/**
 * Evaluates whether a frontier-relative derivation supports current reads,
 * historical reads at a pinned frontier, absence proofs, and full entity scans
 * across six orthogonal zero-I/O dimensions (#1482).
 */
export default class DerivationSupportAssessment {
  readonly #frontier: ConeFrontier;
  readonly #historicallySound: boolean;
  readonly historicalVerification: HistoricalVerificationStatus;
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
    this.#historicallySound = fields.historicallySound;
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

  /** Computes the independent zero-I/O support assessment for `subject` against `liveTips` (or `null` offline). */
  static for(
    subject: SupportSubject,
    liveTips: ReadonlyMap<string, string> | null,
    options: SupportAssessmentOptions = {},
  ): DerivationSupportAssessment {
    requireInstance(liveTips === null || liveTips instanceof Map, 'Support assessment liveTips must be a Map or null');
    const resolved = resolveSubject(subject, options);
    const dimensions = evaluateDimensions(resolved, liveTips, options);
    return new DerivationSupportAssessment(assembleAssessmentFields(resolved, dimensions));
  }

  /** True iff this derivation is historically sound and matches `frontier` exactly. */
  supportsHistoricalReadAt(frontier: ConeFrontier | ReadonlyMap<string, string>): boolean {
    const matched = matchesHistoricalFrontier(this.#frontier, frontier);
    return this.#historicallySound && matched;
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

function evaluateDimensions(
  resolved: ResolvedSubject,
  liveTips: ReadonlyMap<string, string> | null,
  options: SupportAssessmentOptions,
): EvaluatedDimensions {
  const peer = resolveOptionalPeer(options.compareWith, resolved.derivation.lane);
  const targetFrontier = resolveOptionalTargetFrontier(options.targetFrontier);
  const liveTipsAfter = resolveOptionalLiveTipsAfter(options.liveTipsAfter);
  const lawCompatibility = LawCompatibility.evaluate(resolved.derivation, buildLawRequirements(options));
  const lawSupport = LawCompatibility.evaluateSupport(resolved.historicalVerification, lawCompatibility);
  const dotAssessment = DotMembershipAssessment.evaluate({
    frontier: resolved.derivation.frontier,
    causalClosure: resolved.causalClosure,
    dotMembership: resolved.dotMembership,
    liveTips,
  });
  const coverage = partitionCoverage(
    resolved.derivation.frontier,
    resolveCoverageTarget(resolved.derivation.frontier, liveTips, targetFrontier),
  );
  const currency = assessCurrency(resolved.derivation.frontier, liveTips, liveTipsAfter);
  const disagreement = classifyDisagreement(resolved.derivation, {
    lawMatch: lawCompatibility.isCompatible,
    coverage,
    compareWith: peer,
  });
  return { lawCompatibility, lawSupport, dotAssessment, coverage, currency, disagreement };
}

function assembleAssessmentFields(resolved: ResolvedSubject, dim: EvaluatedDimensions): AssessmentFields {
  const historicallySound = isHistoricallySound(resolved, dim);
  const supportsCurrentRead = isCurrentReady(historicallySound, dim);
  return {
    frontier: resolved.derivation.frontier,
    historicalVerification: resolved.historicalVerification,
    lawCompatibility: dim.lawCompatibility,
    lawMatch: dim.lawCompatibility.isCompatible,
    validity: dim.lawSupport.supported ? 'verified' : 'refused',
    causalClosure: resolved.causalClosure.status,
    causalGaps: resolved.causalClosure.gaps,
    dotMembership: dim.dotAssessment.status,
    dotDiscrepancies: dim.dotAssessment.discrepancies,
    ...dim.coverage,
    currency: dim.currency,
    disagreement: dim.disagreement,
    obstructionCode: computeObstructionCode(resolved, dim),
    historicallySound,
    supportsCurrentRead,
    blocksAbsenceProof: !supportsCurrentRead,
    blocksEntityScan: !supportsCurrentRead,
  };
}

function resolveSubject(subject: SupportSubject, options: SupportAssessmentOptions): ResolvedSubject {
  const base = extractBaseSubject(subject);
  const { historicalVerification: hv, causalClosure: cc, dotMembership: dm } = options;
  return {
    derivation: base.derivation,
    historicalVerification: optionalInstance({
      value: hv, fallback: base.derivation.historicalVerification,
      valid: hv instanceof HistoricalVerificationStatus,
      message: 'Support assessment historicalVerification must be a HistoricalVerificationStatus',
    }),
    causalClosure: optionalInstance({
      value: cc, fallback: base.causalClosure,
      valid: cc instanceof CausalClosureWitness,
      message: 'Support assessment causalClosure must be a CausalClosureWitness',
    }),
    dotMembership: optionalInstance({
      value: dm, fallback: base.dotMembership,
      valid: dm instanceof ExactDotMembershipWitness,
      message: 'Support assessment dotMembership must be an ExactDotMembershipWitness',
    }),
  };
}

function optionalInstance<T>(spec: Readonly<{ readonly value: T | undefined; readonly fallback: T; readonly valid: boolean; readonly message: string }>): T {
  if (spec.value === undefined) { return spec.fallback; }
  requireInstance(spec.valid, spec.message);
  return spec.value;
}

function extractBaseSubject(subject: SupportSubject): Readonly<{
  readonly derivation: VerifiedDerivationRecord;
  readonly causalClosure: CausalClosureWitness;
  readonly dotMembership: ExactDotMembershipWitness;
}> {
  if (subject instanceof WitnessedFrontierDerivation) {
    return { derivation: subject.derivation, causalClosure: subject.causalClosure, dotMembership: subject.dotMembership };
  }
  if (subject instanceof VerifiedDerivationRecord) {
    return {
      derivation: subject,
      causalClosure: CausalClosureWitness.unwitnessed(),
      dotMembership: ExactDotMembershipWitness.unwitnessed(),
    };
  }
  throw new ConeRecordError(
    'Support assessment requires a WitnessedFrontierDerivation or VerifiedDerivationRecord',
    { code: 'E_CONE_RECORD_CORRUPT' },
  );
}

function requireInstance(valid: boolean, message: string): void {
  if (!valid) { throw new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT' }); }
}

function resolveOptionalPeer(peer: SupportSubject | undefined, subjectLane: string): VerifiedDerivationRecord | undefined {
  if (peer === undefined) { return undefined; }
  const record = extractPeerRecord(peer);
  if (record.lane !== subjectLane) {
    throw new ConeRecordError('Peer derivation belongs to a different lane', {
      code: 'E_CONE_RECORD_CORRUPT',
      context: { subjectLane, peerLane: record.lane },
    });
  }
  return record;
}

function extractPeerRecord(peer: SupportSubject): VerifiedDerivationRecord {
  if (peer instanceof WitnessedFrontierDerivation) { return peer.derivation; }
  if (peer instanceof VerifiedDerivationRecord) { return peer; }
  throw new ConeRecordError(
    'Support assessment compareWith must be a WitnessedFrontierDerivation or VerifiedDerivationRecord',
    { code: 'E_CONE_RECORD_CORRUPT' },
  );
}

function resolveOptionalTargetFrontier(
  targetFrontier: ReadonlyMap<string, string> | ConeFrontier | undefined,
): ReadonlyMap<string, string> | ConeFrontier | undefined {
  requireInstance(targetFrontier === undefined || targetFrontier instanceof ConeFrontier || targetFrontier instanceof Map, 'Support assessment targetFrontier must be a ConeFrontier or Map');
  return targetFrontier;
}

function resolveOptionalLiveTipsAfter(liveTipsAfter: ReadonlyMap<string, string> | undefined): ReadonlyMap<string, string> | undefined {
  requireInstance(liveTipsAfter === undefined || liveTipsAfter instanceof Map, 'Support assessment liveTipsAfter must be a Map');
  return liveTipsAfter;
}

function buildLawRequirements(options: SupportAssessmentOptions): LawCompatibilityRequirements {
  return {
    ...(options.requiredAdmissionLaw === undefined ? {} : { requiredAdmissionLaw: options.requiredAdmissionLaw }),
    ...(options.requiredDerivationLaw === undefined ? {} : { requiredDerivationLaw: options.requiredDerivationLaw }),
  };
}

function resolveCoverageTarget(
  frontier: ConeFrontier,
  liveTips: ReadonlyMap<string, string> | null,
  targetFrontier: ReadonlyMap<string, string> | ConeFrontier | undefined,
): ReadonlyMap<string, string> {
  if (targetFrontier !== undefined) { return toTipsMap(targetFrontier); }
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
  if (liveTips === null) { return 'unestablished'; }
  if (!frontierMatchesTips(frontier, liveTips)) { return 'historical'; }
  if (liveTipsAfter !== undefined && !frontierMatchesTips(frontier, liveTipsAfter)) { return 'sample-stale'; }
  return 'current';
}

function matchesHistoricalFrontier(
  actual: ConeFrontier,
  expected: ConeFrontier | ReadonlyMap<string, string>,
): boolean {
  if (expected instanceof ConeFrontier) { return actual.equals(expected); }
  if (expected instanceof Map) { return frontierMatchesTips(actual, expected); }
  throw new ConeRecordError('Historical read check requires a ConeFrontier or tip Map', {
    code: 'E_CONE_RECORD_CORRUPT',
  });
}

function frontierMatchesTips(frontier: ConeFrontier, tips: ReadonlyMap<string, string>): boolean {
  const entries = frontier.entries();
  return entries.length === tips.size
    && entries.every(([writer, position]) => tips.get(writer) === position.sha);
}

function isHistoricallySound(resolved: ResolvedSubject, dim: EvaluatedDimensions): boolean {
  return dim.lawSupport.supported
    && resolved.causalClosure.isClosed
    && dim.dotAssessment.isVerified
    && dim.disagreement !== 'incompatible-root';
}

function isCurrentReady(historicallySound: boolean, dim: EvaluatedDimensions): boolean {
  return historicallySound
    && dim.coverage.completeness === 'complete'
    && dim.currency === 'current'
    && dim.disagreement === 'none';
}

function partitionCoverage(frontier: ConeFrontier, targetTips: ReadonlyMap<string, string>): CoveragePartition {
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
  state: Readonly<{
    readonly targetTips: ReadonlyMap<string, string>;
    readonly staleWriters: StaleWriterCoverage[];
    readonly removedWriters: string[];
  }>,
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
  if (removedWriters.length > 0) { return 'incomplete-removed-writers'; }
  if (uncoveredWriters.length > 0) { return 'incomplete-uncovered-writers'; }
  if (staleWriters.length > 0) { return 'incomplete-stale-writers'; }
  return 'complete';
}

function classifyDisagreement(
  derivation: VerifiedDerivationRecord,
  state: Readonly<{
    readonly lawMatch: boolean;
    readonly coverage: CoveragePartition;
    readonly compareWith: VerifiedDerivationRecord | undefined;
  }>,
): DerivationDisagreement {
  if (!state.lawMatch) { return 'incompatible-law'; }
  const peerDisagreement = classifyPeerDisagreement(derivation, state.compareWith);
  if (peerDisagreement !== 'none') { return peerDisagreement; }
  return state.coverage.removedWriters.length > 0 ? 'divergent-frontier' : 'none';
}

function classifyPeerDisagreement(
  derivation: VerifiedDerivationRecord,
  peer: VerifiedDerivationRecord | undefined,
): DerivationDisagreement {
  if (peer === undefined) { return 'none'; }
  if (!sameLaw(derivation, peer)) { return 'incompatible-law'; }
  return comparePeerSameLaw(derivation, peer);
}

function sameLaw(left: VerifiedDerivationRecord, right: VerifiedDerivationRecord): boolean {
  return left.admissionLaw === right.admissionLaw && left.derivationLaw === right.derivationLaw;
}

function comparePeerSameLaw(derivation: VerifiedDerivationRecord, peer: VerifiedDerivationRecord): DerivationDisagreement {
  if (!peer.frontier.equals(derivation.frontier)) { return 'divergent-frontier'; }
  return sameDerivedRoot(derivation, peer) ? 'none' : 'incompatible-root';
}

function sameDerivedRoot(left: VerifiedDerivationRecord, right: VerifiedDerivationRecord): boolean {
  return left.root.equals(right.root) && left.ownedReferences === right.ownedReferences;
}

function computeObstructionCode(resolved: ResolvedSubject, dim: EvaluatedDimensions): string | null {
  if (dim.disagreement === 'incompatible-root') { return E_DERIVATION_ROOT_DIVERGENCE; }
  return witnessObstructionCode(resolved, dim)
    ?? coverageObstructionCode(dim.coverage.completeness, dim.currency);
}

function witnessObstructionCode(resolved: ResolvedSubject, dim: EvaluatedDimensions): string | null {
  return dim.lawSupport.obstructionCode
    ?? resolved.causalClosure.obstructionCode
    ?? dim.dotAssessment.obstructionCode;
}

function coverageObstructionCode(completeness: DerivationCompleteness, currency: DerivationCurrency): string | null {
  if (isRebuildCompleteness(completeness)) { return DerivedBasisRebuildRequiredError.CODE; }
  if (isStaleCoverage(completeness, currency)) { return E_DERIVATION_FRONTIER_STALE; }
  return null;
}

function isRebuildCompleteness(completeness: DerivationCompleteness): boolean {
  return completeness === 'incomplete-removed-writers' || completeness === 'incomplete-uncovered-writers';
}

function isStaleCoverage(completeness: DerivationCompleteness, currency: DerivationCurrency): boolean {
  return completeness === 'incomplete-stale-writers' || currency === 'sample-stale';
}
