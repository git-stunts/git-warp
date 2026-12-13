import ConeRecordError from '../../../errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../errors/DerivedBasisRebuildRequiredError.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../state/DerivedBasisAdmissionEpoch.ts';
import ConeFrontier from '../ConeFrontier.ts';
import VerifiedDerivationHologram from './VerifiedDerivationHologram.ts';

/** Obstruction code when a derivation's law does not match the required law. */
export const E_DERIVATION_INCOMPATIBLE_LAW = 'E_DERIVATION_INCOMPATIBLE_LAW';

/** Obstruction code when all writers are covered but at least one writer tip moved ahead. */
export const E_DERIVATION_FRONTIER_STALE = 'E_DERIVATION_FRONTIER_STALE';

/** Validity of a derivation under the requested admission and derivation law. */
export type DerivationValidity = 'verified' | 'refused';

/** Completeness of a derivation's covered frontier relative to live writer tips. */
export type DerivationCompleteness =
  | 'complete'
  | 'incomplete-uncovered-writers'
  | 'incomplete-stale-writers'
  | 'incomplete-removed-writers';

/** Whether a derivation matches live tips or remains historical. */
export type DerivationCurrency = 'current' | 'historical';

/** Disagreement classification against the required law, live topology, or a peer derivation. */
export type DerivationDisagreement = 'none' | 'incompatible-law' | 'divergent-frontier';

/** One covered writer whose live tip differs from the hologram's folded position. */
export type StaleWriterCoverage = Readonly<{
  readonly writer: string;
  readonly coveredSha: string;
  readonly observedSha: string;
}>;

/** Options controlling support evaluation against a required law or peer derivation. */
export type SupportAssessmentOptions = Readonly<{
  readonly requiredLaw?: string;
  readonly requiredDerivationLaw?: string;
  readonly compareWith?: VerifiedDerivationHologram;
}>;

type CoveragePartition = Readonly<{
  readonly coveredWriters: readonly string[];
  readonly uncoveredWriters: readonly string[];
  readonly staleWriters: readonly StaleWriterCoverage[];
  readonly removedWriters: readonly string[];
  readonly completeness: DerivationCompleteness;
}>;

type AssessmentFields = CoveragePartition & Readonly<{
  readonly frontier: ConeFrontier;
  readonly lawMatch: boolean;
  readonly validity: DerivationValidity;
  readonly currency: DerivationCurrency;
  readonly disagreement: DerivationDisagreement;
  readonly obstructionCode: string | null;
  readonly supportsCurrentRead: boolean;
  readonly blocksAbsenceProof: boolean;
  readonly blocksEntityScan: boolean;
}>;

/**
 * Evaluates whether a frontier-relative `VerifiedDerivationHologram` supports
 * current reads, historical reads at a pinned frontier, absence proofs, and
 * full entity scans without conflating validity, completeness, currency, or law.
 */
export default class DerivationSupportAssessment {
  readonly #frontier: ConeFrontier;
  readonly lawMatch: boolean;
  readonly validity: DerivationValidity;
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
    this.lawMatch = fields.lawMatch;
    this.validity = fields.validity;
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

  /** Computes the explicit 7-dimension support assessment for `hologram` against `liveTips`. */
  static for(
    hologram: VerifiedDerivationHologram,
    liveTips: ReadonlyMap<string, string>,
    options?: SupportAssessmentOptions,
  ): DerivationSupportAssessment {
    requireHologram(hologram);
    const lawMatch = matchesLaw(hologram, options);
    const validity: DerivationValidity = lawMatch ? 'verified' : 'refused';
    const coverage = partitionCoverage(hologram.frontier, liveTips);
    const currency: DerivationCurrency = coverage.completeness === 'complete' ? 'current' : 'historical';
    const disagreement = classifyDisagreement(hologram, { lawMatch, coverage, compareWith: options?.compareWith });
    const obstructionCode = computeObstructionCode(lawMatch, coverage.completeness);
    const operational = computeOperationalSupport({ lawMatch, validity, completeness: coverage.completeness, currency, disagreement });
    return new DerivationSupportAssessment({
      frontier: hologram.frontier,
      lawMatch,
      validity,
      ...coverage,
      currency,
      disagreement,
      obstructionCode,
      ...operational,
    });
  }

  /** True iff this hologram is valid under the required law and covers `frontier` exactly. */
  supportsHistoricalReadAt(frontier: ConeFrontier): boolean {
    if (!(frontier instanceof ConeFrontier)) {
      throw new ConeRecordError('Historical read check requires a ConeFrontier');
    }
    return this.lawMatch && this.validity === 'verified' && this.#frontier.equals(frontier);
  }
}

/** Named entry point matching the spike's `Support.for(hologram, liveTips, options)` notation. */
export const Support = Object.freeze({
  for: (
    hologram: VerifiedDerivationHologram,
    liveTips: ReadonlyMap<string, string>,
    options?: SupportAssessmentOptions,
  ): DerivationSupportAssessment => DerivationSupportAssessment.for(hologram, liveTips, options),
});

function requireHologram(hologram: VerifiedDerivationHologram): void {
  if (!(hologram instanceof VerifiedDerivationHologram)) {
    throw new ConeRecordError('Support assessment requires a VerifiedDerivationHologram');
  }
}

function matchesLaw(
  hologram: VerifiedDerivationHologram,
  options: SupportAssessmentOptions | undefined,
): boolean {
  const requiredAdmission = options?.requiredLaw ?? DERIVED_BASIS_ADMISSION_EPOCH;
  return hologram.admissionLaw === requiredAdmission && matchesDerivationLaw(hologram, options?.requiredDerivationLaw);
}

function matchesDerivationLaw(
  hologram: VerifiedDerivationHologram,
  requiredDerivation: string | undefined,
): boolean {
  return requiredDerivation === undefined || hologram.derivationLaw === requiredDerivation;
}

function computeOperationalSupport(state: {
  readonly lawMatch: boolean;
  readonly validity: DerivationValidity;
  readonly completeness: DerivationCompleteness;
  readonly currency: DerivationCurrency;
  readonly disagreement: DerivationDisagreement;
}): Readonly<{
  readonly supportsCurrentRead: boolean;
  readonly blocksAbsenceProof: boolean;
  readonly blocksEntityScan: boolean;
}> {
  const validAndComplete = state.lawMatch && state.validity === 'verified' && state.completeness === 'complete';
  const supportsCurrentRead = validAndComplete && state.currency === 'current' && state.disagreement === 'none';
  return {
    supportsCurrentRead,
    blocksAbsenceProof: !validAndComplete,
    blocksEntityScan: !validAndComplete,
  };
}

function partitionCoverage(
  frontier: ConeFrontier,
  liveTips: ReadonlyMap<string, string>,
): CoveragePartition {
  const coveredWriters: string[] = [];
  const staleWriters: StaleWriterCoverage[] = [];
  const removedWriters: string[] = [];
  for (const [writer, position] of frontier.entries()) {
    coveredWriters.push(writer);
    classifyCoveredWriter(writer, position.sha, { liveTips, staleWriters, removedWriters });
  }
  const uncoveredWriters = [...liveTips.keys()]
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
    readonly liveTips: ReadonlyMap<string, string>;
    readonly staleWriters: StaleWriterCoverage[];
    readonly removedWriters: string[];
  },
): void {
  const observedSha = state.liveTips.get(writer);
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
  if (peer.admissionLaw !== hologram.admissionLaw || peer.derivationLaw !== hologram.derivationLaw) {
    return 'incompatible-law';
  }
  return peer.frontier.equals(hologram.frontier) ? 'none' : 'divergent-frontier';
}

function computeObstructionCode(
  lawMatch: boolean,
  completeness: DerivationCompleteness,
): string | null {
  if (!lawMatch) {
    return E_DERIVATION_INCOMPATIBLE_LAW;
  }
  if (completeness === 'complete') {
    return null;
  }
  if (completeness === 'incomplete-stale-writers') {
    return E_DERIVATION_FRONTIER_STALE;
  }
  return DerivedBasisRebuildRequiredError.CODE;
}
