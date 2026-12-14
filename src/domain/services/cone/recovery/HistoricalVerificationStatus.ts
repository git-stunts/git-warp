import ConeRecordError from '../../../errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../errors/DerivedBasisRebuildRequiredError.ts';
import { requireIdentity } from '../ConeRecordValidation.ts';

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

  /** Constructs and validates a frozen historical verification status (#1480). */
  constructor(status: HistoricalVerificationState, recordedAdmissionLaw: string) {
    requireVerificationState(status);
    const validatedLaw = requireIdentity(recordedAdmissionLaw, 'recordedAdmissionLaw');
    if (status === 'verified' && validatedLaw === HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW) {
      throw new ConeRecordError('Legacy unverified admission law cannot produce a verified status', {
        context: { recordedAdmissionLaw: validatedLaw },
      });
    }
    this.status = status;
    this.recordedAdmissionLaw = validatedLaw;
    Object.freeze(this);
  }

  /** Creates a verified historical status for a non-legacy admission law (#1480). */
  static verified(recordedAdmissionLaw: string): HistoricalVerificationStatus {
    return new HistoricalVerificationStatus('verified', recordedAdmissionLaw);
  }

  /** Creates an unverified historical status, defaulting to the legacy pre-epoch law (#1480). */
  static unverified(
    recordedAdmissionLaw: string = HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW,
  ): HistoricalVerificationStatus {
    return new HistoricalVerificationStatus('unverified', recordedAdmissionLaw);
  }

  /** Classifies a recorded admission law as verified or legacy-unverified (#1480). */
  static forRecordedAdmissionLaw(recordedAdmissionLaw: string): HistoricalVerificationStatus {
    if (recordedAdmissionLaw === HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW) {
      return HistoricalVerificationStatus.unverified(recordedAdmissionLaw);
    }
    return HistoricalVerificationStatus.verified(recordedAdmissionLaw);
  }

  /** True iff the derivation satisfied its recorded admission checks (#1480). */
  get isVerified(): boolean {
    return this.status === 'verified';
  }

  /** Obstruction code when historical verification is absent (#1480). */
  get obstructionCode(): string | null {
    return this.isVerified ? null : DerivedBasisRebuildRequiredError.CODE;
  }

  /** Structural value equality across status and recorded admission law (#1480). */
  equals(other: HistoricalVerificationStatus): boolean {
    return other instanceof HistoricalVerificationStatus
      && other.status === this.status
      && other.recordedAdmissionLaw === this.recordedAdmissionLaw;
  }
}

function requireVerificationState(status: HistoricalVerificationState): void {
  if (status !== 'verified' && status !== 'unverified') {
    throw new ConeRecordError('Historical verification status must be verified or unverified', {
      context: { status },
    });
  }
}
