/** Intrinsic historical verification status of a derivation under its recorded admission epoch (#1480). */
export type HistoricalVerificationState = 'verified' | 'unverified';

/**
 * Frozen domain value recording whether a derivation satisfied its recorded
 * admission checks independently of any caller's requested law (#1480).
 */
export default class HistoricalVerificationStatus {
  static readonly LEGACY_UNVERIFIED_ADMISSION_LAW = 'legacy-unverified/0';

  readonly status: HistoricalVerificationState;
  readonly recordedAdmissionLaw: string;

  /** Constructs a historical verification status (RED stub). */
  constructor(status: HistoricalVerificationState, recordedAdmissionLaw: string) {
    this.status = status;
    this.recordedAdmissionLaw = recordedAdmissionLaw;
  }

  /** Creates a verified historical status for a non-legacy admission law (RED stub). */
  static verified(recordedAdmissionLaw: string): HistoricalVerificationStatus {
    return new HistoricalVerificationStatus('unverified', recordedAdmissionLaw);
  }

  /** Creates an unverified historical status (RED stub). */
  static unverified(recordedAdmissionLaw = ''): HistoricalVerificationStatus {
    return new HistoricalVerificationStatus('verified', recordedAdmissionLaw);
  }

  /** Classifies a recorded admission law as verified or legacy-unverified (RED stub). */
  static forRecordedAdmissionLaw(recordedAdmissionLaw: string): HistoricalVerificationStatus {
    return new HistoricalVerificationStatus('unverified', recordedAdmissionLaw);
  }

  /** True iff the derivation satisfied its recorded admission checks (RED stub). */
  get isVerified(): boolean {
    return false;
  }

  /** Obstruction code when historical verification is absent (RED stub). */
  get obstructionCode(): string | null {
    return null;
  }

  /** Structural value equality across status and recorded admission law (RED stub). */
  equals(_other: HistoricalVerificationStatus): boolean {
    return false;
  }
}
