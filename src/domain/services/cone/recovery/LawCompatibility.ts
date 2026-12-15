import ConeRecordError from '../../../errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../errors/DerivedBasisRebuildRequiredError.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../state/DerivedBasisAdmissionEpoch.ts';
import HistoricalVerificationStatus, { requireLawIdentity } from './HistoricalVerificationStatus.ts';

/** Obstruction code when a derivation's admission or derivation law mismatches the requested law (#1480). */
export const E_DERIVATION_INCOMPATIBLE_LAW = 'E_DERIVATION_INCOMPATIBLE_LAW';

/** Compatibility verdict comparing recorded admission and derivation laws to requested laws (#1480). */
export type LawCompatibilityVerdict =
  | 'compatible'
  | 'incompatible-admission-law'
  | 'incompatible-derivation-law';

/** Recorded admission and derivation laws carried by a derivation subject (#1480). */
export type LawCompatibilitySubject = Readonly<{
  readonly admissionLaw: string;
  readonly derivationLaw: string;
}>;

/** Caller-requested admission and derivation law requirements (#1480). */
export type LawCompatibilityRequirements = Readonly<{
  readonly requiredAdmissionLaw?: string;
  readonly requiredDerivationLaw?: string;
}>;

/** Fields identifying a recorded-vs-requested law comparison (#1480). */
export type LawCompatibilityFields = Readonly<{
  readonly recordedAdmissionLaw: string;
  readonly requiredAdmissionLaw: string;
  readonly recordedDerivationLaw: string;
  readonly requiredDerivationLaw: string;
}>;

/** Combined support verdict across historical verification and requested-law compatibility (#1480). */
export type LawSupportEvaluation = Readonly<{
  readonly supported: boolean;
  readonly obstructionCode: string | null;
}>;

/**
 * Frozen domain value comparing a derivation's recorded admission and derivation
 * laws against caller-requested laws (#1480).
 */
export default class LawCompatibility {
  readonly verdict: LawCompatibilityVerdict;
  readonly recordedAdmissionLaw: string;
  readonly requiredAdmissionLaw: string;
  readonly recordedDerivationLaw: string;
  readonly requiredDerivationLaw: string;

  /** Constructs and validates a frozen law compatibility evaluation (#1480). */
  constructor(fields: LawCompatibilityFields) {
    this.recordedAdmissionLaw = requireLawIdentity(fields.recordedAdmissionLaw, 'recordedAdmissionLaw');
    this.requiredAdmissionLaw = requireLawIdentity(fields.requiredAdmissionLaw, 'requiredAdmissionLaw');
    this.recordedDerivationLaw = requireLawIdentity(fields.recordedDerivationLaw, 'recordedDerivationLaw');
    this.requiredDerivationLaw = requireLawIdentity(fields.requiredDerivationLaw, 'requiredDerivationLaw');
    this.verdict = classifyLawVerdict(this);
    Object.freeze(this);
  }

  /** Evaluates recorded laws against optional caller-requested laws (#1480). */
  static evaluate(
    subject: LawCompatibilitySubject,
    requirements: LawCompatibilityRequirements = {},
  ): LawCompatibility {
    const recordedAdmissionLaw = requireLawIdentity(subject.admissionLaw, 'admissionLaw');
    const recordedDerivationLaw = requireLawIdentity(subject.derivationLaw, 'derivationLaw');
    return new LawCompatibility({
      recordedAdmissionLaw,
      requiredAdmissionLaw: requirements.requiredAdmissionLaw ?? DERIVED_BASIS_ADMISSION_EPOCH,
      recordedDerivationLaw,
      requiredDerivationLaw: requirements.requiredDerivationLaw ?? recordedDerivationLaw,
    });
  }

  /**
   * Evaluates combined support from historical verification and requested-law compatibility.
   * Refuses support on law incompatibility even when historical verification succeeded (#1480).
   */
  static evaluateSupport(
    verification: HistoricalVerificationStatus,
    compatibility: LawCompatibility,
  ): LawSupportEvaluation {
    requireVerificationStatus(verification);
    requireLawCompatibility(compatibility);
    requireMatchingAdmissionLaw(verification, compatibility);
    if (!compatibility.isCompatible) {
      return Object.freeze({ supported: false, obstructionCode: E_DERIVATION_INCOMPATIBLE_LAW });
    }
    if (!verification.isVerified) {
      return Object.freeze({ supported: false, obstructionCode: DerivedBasisRebuildRequiredError.CODE });
    }
    return Object.freeze({ supported: true, obstructionCode: null });
  }

  /** True iff both admission and derivation laws match the requested laws (#1480). */
  get isCompatible(): boolean {
    return this.verdict === 'compatible';
  }

  /** Obstruction code when the recorded laws do not match the requested laws (#1480). */
  get obstructionCode(): string | null {
    return this.isCompatible ? null : E_DERIVATION_INCOMPATIBLE_LAW;
  }

  /** Structural value equality across recorded and required laws (#1480). */
  equals(other: LawCompatibility): boolean {
    return other instanceof LawCompatibility
      && sameAdmissionLaws(this, other)
      && sameDerivationLaws(this, other);
  }
}

function classifyLawVerdict(fields: LawCompatibilityFields): LawCompatibilityVerdict {
  if (fields.recordedAdmissionLaw !== fields.requiredAdmissionLaw) {
    return 'incompatible-admission-law';
  }
  return fields.recordedDerivationLaw === fields.requiredDerivationLaw
    ? 'compatible'
    : 'incompatible-derivation-law';
}

function sameAdmissionLaws(left: LawCompatibility, right: LawCompatibility): boolean {
  return left.recordedAdmissionLaw === right.recordedAdmissionLaw
    && left.requiredAdmissionLaw === right.requiredAdmissionLaw;
}

function sameDerivationLaws(left: LawCompatibility, right: LawCompatibility): boolean {
  return left.recordedDerivationLaw === right.recordedDerivationLaw
    && left.requiredDerivationLaw === right.requiredDerivationLaw;
}

function requireVerificationStatus(verification: HistoricalVerificationStatus): void {
  if (!(verification instanceof HistoricalVerificationStatus)) {
    throw new ConeRecordError('Law support evaluation requires a HistoricalVerificationStatus');
  }
}

function requireLawCompatibility(compatibility: LawCompatibility): void {
  if (!(compatibility instanceof LawCompatibility)) {
    throw new ConeRecordError('Law support evaluation requires a LawCompatibility');
  }
}

function requireMatchingAdmissionLaw(
  verification: HistoricalVerificationStatus,
  compatibility: LawCompatibility,
): void {
  if (verification.recordedAdmissionLaw !== compatibility.recordedAdmissionLaw) {
    throw new ConeRecordError(
      'Law support evaluation requires matching recordedAdmissionLaw across verification and compatibility',
      {
        context: {
          verificationAdmissionLaw: verification.recordedAdmissionLaw,
          compatibilityAdmissionLaw: compatibility.recordedAdmissionLaw,
        },
      },
    );
  }
}
