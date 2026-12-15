import { describe, expect, it } from 'vitest';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import ConeBasis from '../../../../../../src/domain/services/cone/ConeBasis.ts';
import StoredConeBasis from '../../../../../../src/domain/services/cone/StoredConeBasis.ts';
import HistoricalVerificationStatus, {
  requireLawIdentity,
} from '../../../../../../src/domain/services/cone/recovery/HistoricalVerificationStatus.ts';
import VerifiedDerivationRecord from '../../../../../../src/domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../../../../../src/domain/services/state/DerivedBasisAdmissionEpoch.ts';
import { buildConeDerivationRef } from '../../../../../../src/domain/utils/ConeRefLayout.ts';

const REV = 'a'.repeat(40);
const OLDER_ADMISSION_EPOCH = 'add-dot-ownership/0';
const DERIVATION_LAW = 'cone-record-trie/7';

function buildRecord(admissionLaw: string): VerifiedDerivationRecord {
  const stored = new StoredConeBasis(ConeBasis.empty(), REV);
  return new VerifiedDerivationRecord({
    lane: 'events',
    derivationId: 'd1',
    derivationRef: buildConeDerivationRef('events', 'd1'),
    stored,
    admissionLaw,
    derivationLaw: DERIVATION_LAW,
    predecessorRevision: null,
    patchesValidated: 2,
  });
}

describe('HistoricalVerificationStatus', () => {
  it('constructs a frozen verified status for active and older admission epochs', () => {
    const current = HistoricalVerificationStatus.verified(DERIVED_BASIS_ADMISSION_EPOCH);
    expect(Object.isFrozen(current)).toBe(true);
    expect(current.status).toBe('verified');
    expect(current.recordedAdmissionLaw).toBe(DERIVED_BASIS_ADMISSION_EPOCH);
    expect(current.isVerified).toBe(true);
    expect(current.obstructionCode).toBeNull();

    const older = HistoricalVerificationStatus.verified(OLDER_ADMISSION_EPOCH);
    expect(Object.isFrozen(older)).toBe(true);
    expect(older.status).toBe('verified');
    expect(older.recordedAdmissionLaw).toBe(OLDER_ADMISSION_EPOCH);
    expect(older.isVerified).toBe(true);
    expect(older.obstructionCode).toBeNull();
  });

  it('constructs a frozen unverified status with default legacy law or an explicit law', () => {
    const legacy = HistoricalVerificationStatus.unverified();
    expect(Object.isFrozen(legacy)).toBe(true);
    expect(legacy.status).toBe('unverified');
    expect(legacy.recordedAdmissionLaw).toBe(HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW);
    expect(legacy.isVerified).toBe(false);
    expect(legacy.obstructionCode).toBe(DerivedBasisRebuildRequiredError.CODE);

    const explicit = HistoricalVerificationStatus.unverified(OLDER_ADMISSION_EPOCH);
    expect(Object.isFrozen(explicit)).toBe(true);
    expect(explicit.status).toBe('unverified');
    expect(explicit.recordedAdmissionLaw).toBe(OLDER_ADMISSION_EPOCH);
    expect(explicit.isVerified).toBe(false);
    expect(explicit.obstructionCode).toBe(DerivedBasisRebuildRequiredError.CODE);
  });

  it('classifies recorded admission laws via forRecordedAdmissionLaw', () => {
    const current = HistoricalVerificationStatus.forRecordedAdmissionLaw(DERIVED_BASIS_ADMISSION_EPOCH);
    expect(current.status).toBe('verified');
    expect(current.isVerified).toBe(true);
    expect(current.obstructionCode).toBeNull();

    const older = HistoricalVerificationStatus.forRecordedAdmissionLaw(OLDER_ADMISSION_EPOCH);
    expect(older.status).toBe('verified');
    expect(older.isVerified).toBe(true);
    expect(older.recordedAdmissionLaw).toBe(OLDER_ADMISSION_EPOCH);

    const legacy = HistoricalVerificationStatus.forRecordedAdmissionLaw(
      HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW,
    );
    expect(legacy.status).toBe('unverified');
    expect(legacy.isVerified).toBe(false);
    expect(legacy.obstructionCode).toBe(DerivedBasisRebuildRequiredError.CODE);
  });

  it('refuses invalid status values, blank or untrimmed admission laws, and verified legacy admission laws', () => {
    expect(() => HistoricalVerificationStatus.verified(
      HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW,
    )).toThrow(ConeRecordError);
    expect(() => new HistoricalVerificationStatus(
      'verified',
      HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW,
    )).toThrow(ConeRecordError);
    expect(() => HistoricalVerificationStatus.verified('')).toThrow(ConeRecordError);
    expect(() => HistoricalVerificationStatus.verified('   ')).toThrow(ConeRecordError);
    expect(() => HistoricalVerificationStatus.verified(` ${DERIVED_BASIS_ADMISSION_EPOCH} `)).toThrow(ConeRecordError);
    expect(() => HistoricalVerificationStatus.unverified('')).toThrow(ConeRecordError);
    expect(() => HistoricalVerificationStatus.unverified('   ')).toThrow(ConeRecordError);
    expect(() => HistoricalVerificationStatus.unverified(` ${HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW} `)).toThrow(ConeRecordError);
    expect(() => HistoricalVerificationStatus.forRecordedAdmissionLaw('')).toThrow(ConeRecordError);
    expect(() => HistoricalVerificationStatus.forRecordedAdmissionLaw('   ')).toThrow(ConeRecordError);
    expect(() => HistoricalVerificationStatus.forRecordedAdmissionLaw(` ${HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW} `)).toThrow(ConeRecordError);
    expect(() => new HistoricalVerificationStatus('unverified', '')).toThrow(ConeRecordError);
    expect(() => buildRecord('   ')).toThrow(ConeRecordError);
    expect(() => buildRecord(` ${DERIVED_BASIS_ADMISSION_EPOCH} `)).toThrow(ConeRecordError);
    expect(requireLawIdentity(DERIVED_BASIS_ADMISSION_EPOCH, 'admissionLaw')).toBe(DERIVED_BASIS_ADMISSION_EPOCH);
    // @ts-expect-error runtime guard for invalid historical verification state
    expect(() => new HistoricalVerificationStatus('refused', DERIVED_BASIS_ADMISSION_EPOCH)).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for non-string recordedAdmissionLaw
    expect(() => HistoricalVerificationStatus.verified(123)).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for non-string law identity
    expect(() => requireLawIdentity(123, 'admissionLaw')).toThrow(ConeRecordError);
  });

  it('evaluates structural equality across status, recordedAdmissionLaw, and runtime type', () => {
    const verifiedCurrent = HistoricalVerificationStatus.verified(DERIVED_BASIS_ADMISSION_EPOCH);
    const verifiedCurrentCopy = new HistoricalVerificationStatus('verified', DERIVED_BASIS_ADMISSION_EPOCH);
    const verifiedOlder = HistoricalVerificationStatus.verified(OLDER_ADMISSION_EPOCH);
    const unverifiedOlder = HistoricalVerificationStatus.unverified(OLDER_ADMISSION_EPOCH);
    const unverifiedLegacy = HistoricalVerificationStatus.unverified();
    const unverifiedLegacyCopy = HistoricalVerificationStatus.forRecordedAdmissionLaw(
      HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW,
    );

    expect(verifiedCurrent.equals(verifiedCurrentCopy)).toBe(true);
    expect(unverifiedLegacy.equals(unverifiedLegacyCopy)).toBe(true);
    expect(verifiedCurrent.equals(verifiedOlder)).toBe(false);
    expect(verifiedOlder.equals(unverifiedOlder)).toBe(false);
    expect(unverifiedOlder.equals(unverifiedLegacy)).toBe(false);
    // @ts-expect-error runtime guard for non-HistoricalVerificationStatus values
    expect(verifiedCurrent.equals({ status: 'verified', recordedAdmissionLaw: DERIVED_BASIS_ADMISSION_EPOCH })).toBe(false);
  });

  it('derives historicalVerification on VerifiedDerivationRecord from recorded admissionLaw', () => {
    const currentRecord = buildRecord(DERIVED_BASIS_ADMISSION_EPOCH);
    expect(currentRecord.historicalVerification.equals(
      HistoricalVerificationStatus.verified(DERIVED_BASIS_ADMISSION_EPOCH),
    )).toBe(true);

    const olderRecord = buildRecord(OLDER_ADMISSION_EPOCH);
    expect(olderRecord.historicalVerification.isVerified).toBe(true);
    expect(olderRecord.historicalVerification.recordedAdmissionLaw).toBe(OLDER_ADMISSION_EPOCH);

    const legacyRecord = buildRecord(HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW);
    expect(legacyRecord.historicalVerification.isVerified).toBe(false);
    expect(legacyRecord.historicalVerification.obstructionCode).toBe(DerivedBasisRebuildRequiredError.CODE);
  });
});
