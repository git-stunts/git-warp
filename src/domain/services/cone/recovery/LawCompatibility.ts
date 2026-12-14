import type HistoricalVerificationStatus from './HistoricalVerificationStatus.ts';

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

  /** Constructs a law compatibility evaluation (RED stub). */
  constructor(fields: LawCompatibilityFields) {
    this.verdict = 'compatible';
    this.recordedAdmissionLaw = fields.recordedAdmissionLaw;
    this.requiredAdmissionLaw = fields.requiredAdmissionLaw;
    this.recordedDerivationLaw = fields.recordedDerivationLaw;
    this.requiredDerivationLaw = fields.requiredDerivationLaw;
  }

  /** Evaluates recorded laws against optional caller-requested laws (RED stub). */
  static evaluate(
    subject: LawCompatibilitySubject,
    requirements: LawCompatibilityRequirements = {},
  ): LawCompatibility {
    return new LawCompatibility({
      recordedAdmissionLaw: subject.admissionLaw,
      requiredAdmissionLaw: requirements.requiredAdmissionLaw ?? '',
      recordedDerivationLaw: subject.derivationLaw,
      requiredDerivationLaw: requirements.requiredDerivationLaw ?? '',
    });
  }

  /** Evaluates combined support from historical verification and law compatibility (RED stub). */
  static evaluateSupport(
    _verification: HistoricalVerificationStatus,
    _compatibility: LawCompatibility,
  ): LawSupportEvaluation {
    return { supported: false, obstructionCode: null };
  }

  /** True iff both admission and derivation laws are compatible (RED stub). */
  get isCompatible(): boolean {
    return false;
  }

  /** Obstruction code when the laws are incompatible (RED stub). */
  get obstructionCode(): string | null {
    return null;
  }

  /** Structural value equality across recorded and required laws (RED stub). */
  equals(_other: LawCompatibility): boolean {
    return false;
  }
}
