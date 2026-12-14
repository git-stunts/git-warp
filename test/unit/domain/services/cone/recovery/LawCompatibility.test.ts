import { describe, expect, it } from 'vitest';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import ConeBasis from '../../../../../../src/domain/services/cone/ConeBasis.ts';
import StoredConeBasis from '../../../../../../src/domain/services/cone/StoredConeBasis.ts';
import HistoricalVerificationStatus from '../../../../../../src/domain/services/cone/recovery/HistoricalVerificationStatus.ts';
import LawCompatibility, {
  E_DERIVATION_INCOMPATIBLE_LAW,
  type LawCompatibilityVerdict,
} from '../../../../../../src/domain/services/cone/recovery/LawCompatibility.ts';
import VerifiedDerivationRecord from '../../../../../../src/domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../../../../../src/domain/services/state/DerivedBasisAdmissionEpoch.ts';
import { buildConeDerivationRef } from '../../../../../../src/domain/utils/ConeRefLayout.ts';

const REV = 'a'.repeat(40);
const OLDER_ADMISSION_EPOCH = 'add-dot-ownership/0';
const DERIVATION_LAW_V7 = 'cone-record-trie/7';
const DERIVATION_LAW_V8 = 'cone-record-trie/8';

function buildRecord(admissionLaw: string, derivationLaw = DERIVATION_LAW_V7): VerifiedDerivationRecord {
  const stored = new StoredConeBasis(ConeBasis.empty(), REV);
  return new VerifiedDerivationRecord({
    lane: 'events',
    derivationId: 'd1',
    derivationRef: buildConeDerivationRef('events', 'd1'),
    stored,
    admissionLaw,
    derivationLaw,
    predecessorRevision: null,
    patchesValidated: 4,
  });
}

describe('LawCompatibility', () => {
  it('evaluates compatible laws using default requirements and explicit matching requirements', () => {
    const defaultCompat = LawCompatibility.evaluate({
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: DERIVATION_LAW_V7,
    });
    expect(Object.isFrozen(defaultCompat)).toBe(true);
    expect(defaultCompat.verdict).toBe('compatible');
    expect(defaultCompat.isCompatible).toBe(true);
    expect(defaultCompat.obstructionCode).toBeNull();
    expect(defaultCompat.recordedAdmissionLaw).toBe(DERIVED_BASIS_ADMISSION_EPOCH);
    expect(defaultCompat.requiredAdmissionLaw).toBe(DERIVED_BASIS_ADMISSION_EPOCH);
    expect(defaultCompat.recordedDerivationLaw).toBe(DERIVATION_LAW_V7);
    expect(defaultCompat.requiredDerivationLaw).toBe(DERIVATION_LAW_V7);

    const emptyReqCompat = LawCompatibility.evaluate(
      { admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH, derivationLaw: DERIVATION_LAW_V7 },
      {},
    );
    expect(emptyReqCompat.equals(defaultCompat)).toBe(true);

    const explicitCompat = LawCompatibility.evaluate(
      { admissionLaw: OLDER_ADMISSION_EPOCH, derivationLaw: DERIVATION_LAW_V7 },
      { requiredAdmissionLaw: OLDER_ADMISSION_EPOCH, requiredDerivationLaw: DERIVATION_LAW_V7 },
    );
    expect(explicitCompat.verdict).toBe('compatible');
    expect(explicitCompat.isCompatible).toBe(true);
    expect(explicitCompat.obstructionCode).toBeNull();
  });

  it('classifies admission-law incompatibility ahead of derivation-law incompatibility', () => {
    const admissionMismatch = LawCompatibility.evaluate({
      admissionLaw: OLDER_ADMISSION_EPOCH,
      derivationLaw: DERIVATION_LAW_V7,
    });
    expect(admissionMismatch.verdict).toBe('incompatible-admission-law');
    expect(admissionMismatch.isCompatible).toBe(false);
    expect(admissionMismatch.obstructionCode).toBe(E_DERIVATION_INCOMPATIBLE_LAW);

    const bothMismatch = LawCompatibility.evaluate(
      { admissionLaw: OLDER_ADMISSION_EPOCH, derivationLaw: DERIVATION_LAW_V7 },
      { requiredAdmissionLaw: DERIVED_BASIS_ADMISSION_EPOCH, requiredDerivationLaw: DERIVATION_LAW_V8 },
    );
    expect(bothMismatch.verdict).toBe('incompatible-admission-law');
    expect(bothMismatch.isCompatible).toBe(false);
    expect(bothMismatch.obstructionCode).toBe(E_DERIVATION_INCOMPATIBLE_LAW);

    const derivationMismatch = LawCompatibility.evaluate(
      { admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH, derivationLaw: DERIVATION_LAW_V7 },
      { requiredDerivationLaw: DERIVATION_LAW_V8 },
    );
    expect(derivationMismatch.verdict).toBe('incompatible-derivation-law');
    expect(derivationMismatch.isCompatible).toBe(false);
    expect(derivationMismatch.obstructionCode).toBe(E_DERIVATION_INCOMPATIBLE_LAW);
  });

  it('validates all four law identities in constructor and evaluate', () => {
    const valid = {
      recordedAdmissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      requiredAdmissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      recordedDerivationLaw: DERIVATION_LAW_V7,
      requiredDerivationLaw: DERIVATION_LAW_V7,
    };

    expect(Object.isFrozen(new LawCompatibility(valid))).toBe(true);
    expect(() => new LawCompatibility({ ...valid, recordedAdmissionLaw: '' })).toThrow(ConeRecordError);
    expect(() => new LawCompatibility({ ...valid, recordedAdmissionLaw: '   ' })).toThrow(ConeRecordError);
    expect(() => new LawCompatibility({ ...valid, recordedAdmissionLaw: ` ${DERIVED_BASIS_ADMISSION_EPOCH} ` })).toThrow(ConeRecordError);
    expect(() => new LawCompatibility({ ...valid, requiredAdmissionLaw: '' })).toThrow(ConeRecordError);
    expect(() => new LawCompatibility({ ...valid, requiredAdmissionLaw: ` ${DERIVED_BASIS_ADMISSION_EPOCH}` })).toThrow(ConeRecordError);
    expect(() => new LawCompatibility({ ...valid, recordedDerivationLaw: '' })).toThrow(ConeRecordError);
    expect(() => new LawCompatibility({ ...valid, recordedDerivationLaw: `${DERIVATION_LAW_V7} ` })).toThrow(ConeRecordError);
    expect(() => new LawCompatibility({ ...valid, requiredDerivationLaw: '' })).toThrow(ConeRecordError);
    expect(() => new LawCompatibility({ ...valid, requiredDerivationLaw: '   ' })).toThrow(ConeRecordError);

    expect(() => LawCompatibility.evaluate({
      admissionLaw: '',
      derivationLaw: DERIVATION_LAW_V7,
    })).toThrow(ConeRecordError);
    expect(() => LawCompatibility.evaluate({
      admissionLaw: ` ${DERIVED_BASIS_ADMISSION_EPOCH} `,
      derivationLaw: DERIVATION_LAW_V7,
    })).toThrow(ConeRecordError);
    expect(() => LawCompatibility.evaluate({
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: '',
    })).toThrow(ConeRecordError);
    expect(() => LawCompatibility.evaluate({
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: '   ',
    })).toThrow(ConeRecordError);
    expect(() => LawCompatibility.evaluate(
      { admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH, derivationLaw: DERIVATION_LAW_V7 },
      { requiredAdmissionLaw: '' },
    )).toThrow(ConeRecordError);
    expect(() => LawCompatibility.evaluate(
      { admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH, derivationLaw: DERIVATION_LAW_V7 },
      { requiredAdmissionLaw: ` ${DERIVED_BASIS_ADMISSION_EPOCH} ` },
    )).toThrow(ConeRecordError);
    expect(() => LawCompatibility.evaluate(
      { admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH, derivationLaw: DERIVATION_LAW_V7 },
      { requiredDerivationLaw: '' },
    )).toThrow(ConeRecordError);
    expect(() => LawCompatibility.evaluate(
      { admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH, derivationLaw: DERIVATION_LAW_V7 },
      { requiredDerivationLaw: ` ${DERIVATION_LAW_V7} ` },
    )).toThrow(ConeRecordError);
    expect(() => buildRecord(DERIVED_BASIS_ADMISSION_EPOCH, '   ')).toThrow(ConeRecordError);
    expect(() => buildRecord(DERIVED_BASIS_ADMISSION_EPOCH, ` ${DERIVATION_LAW_V7} `)).toThrow(ConeRecordError);
  });

  it('evaluates structural equality across all four law fields and runtime type', () => {
    const base = new LawCompatibility({
      recordedAdmissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      requiredAdmissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      recordedDerivationLaw: DERIVATION_LAW_V7,
      requiredDerivationLaw: DERIVATION_LAW_V7,
    });
    const same = LawCompatibility.evaluate({
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: DERIVATION_LAW_V7,
    });

    expect(base.equals(same)).toBe(true);
    expect(base.equals(new LawCompatibility({
      recordedAdmissionLaw: OLDER_ADMISSION_EPOCH,
      requiredAdmissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      recordedDerivationLaw: DERIVATION_LAW_V7,
      requiredDerivationLaw: DERIVATION_LAW_V7,
    }))).toBe(false);
    expect(base.equals(new LawCompatibility({
      recordedAdmissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      requiredAdmissionLaw: OLDER_ADMISSION_EPOCH,
      recordedDerivationLaw: DERIVATION_LAW_V7,
      requiredDerivationLaw: DERIVATION_LAW_V7,
    }))).toBe(false);
    expect(base.equals(new LawCompatibility({
      recordedAdmissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      requiredAdmissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      recordedDerivationLaw: DERIVATION_LAW_V8,
      requiredDerivationLaw: DERIVATION_LAW_V7,
    }))).toBe(false);
    expect(base.equals(new LawCompatibility({
      recordedAdmissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      requiredAdmissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      recordedDerivationLaw: DERIVATION_LAW_V7,
      requiredDerivationLaw: DERIVATION_LAW_V8,
    }))).toBe(false);
    // @ts-expect-error runtime guard for non-LawCompatibility values
    expect(base.equals({ verdict: 'compatible' })).toBe(false);
  });

  it.each<{
    readonly label: string;
    readonly verified: boolean;
    readonly admissionLaw: string;
    readonly derivationLaw: string;
    readonly requiredAdmissionLaw?: string;
    readonly requiredDerivationLaw?: string;
    readonly expectedVerdict: LawCompatibilityVerdict;
    readonly expectedSupported: boolean;
    readonly expectedObstruction: string | null;
  }>([
    {
      label: 'verified x compatible',
      verified: true,
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: DERIVATION_LAW_V7,
      expectedVerdict: 'compatible',
      expectedSupported: true,
      expectedObstruction: null,
    },
    {
      label: 'verified x incompatible-admission-law',
      verified: true,
      admissionLaw: OLDER_ADMISSION_EPOCH,
      derivationLaw: DERIVATION_LAW_V7,
      expectedVerdict: 'incompatible-admission-law',
      expectedSupported: false,
      expectedObstruction: E_DERIVATION_INCOMPATIBLE_LAW,
    },
    {
      label: 'verified x incompatible-derivation-law',
      verified: true,
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: DERIVATION_LAW_V7,
      requiredDerivationLaw: DERIVATION_LAW_V8,
      expectedVerdict: 'incompatible-derivation-law',
      expectedSupported: false,
      expectedObstruction: E_DERIVATION_INCOMPATIBLE_LAW,
    },
    {
      label: 'unverified x compatible',
      verified: false,
      admissionLaw: HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW,
      derivationLaw: DERIVATION_LAW_V7,
      requiredAdmissionLaw: HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW,
      expectedVerdict: 'compatible',
      expectedSupported: false,
      expectedObstruction: DerivedBasisRebuildRequiredError.CODE,
    },
    {
      label: 'unverified x incompatible-admission-law',
      verified: false,
      admissionLaw: HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW,
      derivationLaw: DERIVATION_LAW_V7,
      expectedVerdict: 'incompatible-admission-law',
      expectedSupported: false,
      expectedObstruction: E_DERIVATION_INCOMPATIBLE_LAW,
    },
    {
      label: 'unverified x incompatible-derivation-law',
      verified: false,
      admissionLaw: HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW,
      derivationLaw: DERIVATION_LAW_V7,
      requiredAdmissionLaw: HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW,
      requiredDerivationLaw: DERIVATION_LAW_V8,
      expectedVerdict: 'incompatible-derivation-law',
      expectedSupported: false,
      expectedObstruction: E_DERIVATION_INCOMPATIBLE_LAW,
    },
  ])('evaluateSupport handles $label', ({
    verified,
    admissionLaw,
    derivationLaw,
    requiredAdmissionLaw,
    requiredDerivationLaw,
    expectedVerdict,
    expectedSupported,
    expectedObstruction,
  }) => {
    const verification = verified
      ? HistoricalVerificationStatus.verified(admissionLaw)
      : HistoricalVerificationStatus.unverified(admissionLaw);
    const compatibility = LawCompatibility.evaluate(
      { admissionLaw, derivationLaw },
      {
        ...(requiredAdmissionLaw !== undefined ? { requiredAdmissionLaw } : {}),
        ...(requiredDerivationLaw !== undefined ? { requiredDerivationLaw } : {}),
      },
    );
    expect(compatibility.verdict).toBe(expectedVerdict);
    const support = LawCompatibility.evaluateSupport(verification, compatibility);
    expect(Object.isFrozen(support)).toBe(true);
    expect(support).toEqual({
      supported: expectedSupported,
      obstructionCode: expectedObstruction,
    });
  });

  it('rejects non-instance arguments and cross-derivation recordedAdmissionLaw splicing in evaluateSupport', () => {
    const verification = HistoricalVerificationStatus.verified(DERIVED_BASIS_ADMISSION_EPOCH);
    const compatibility = LawCompatibility.evaluate({
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: DERIVATION_LAW_V7,
    });
    const olderVerification = HistoricalVerificationStatus.verified(OLDER_ADMISSION_EPOCH);

    // @ts-expect-error runtime guard for non-HistoricalVerificationStatus argument
    expect(() => LawCompatibility.evaluateSupport({ isVerified: true }, compatibility)).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for non-LawCompatibility argument
    expect(() => LawCompatibility.evaluateSupport(verification, { isCompatible: true })).toThrow(ConeRecordError);
    expect(() => LawCompatibility.evaluateSupport(olderVerification, compatibility)).toThrow(ConeRecordError);
  });

  it('keeps older-epoch historical verification true while refusing stricter requested-law support on VerifiedDerivationRecord', () => {
    const olderEpochRecord = buildRecord(OLDER_ADMISSION_EPOCH, DERIVATION_LAW_V7);
    expect(olderEpochRecord.historicalVerification.status).toBe('verified');
    expect(olderEpochRecord.historicalVerification.isVerified).toBe(true);

    const stricterCompat = olderEpochRecord.evaluateLawCompatibility();
    expect(stricterCompat.verdict).toBe('incompatible-admission-law');
    expect(stricterCompat.obstructionCode).toBe(E_DERIVATION_INCOMPATIBLE_LAW);
    expect(olderEpochRecord.evaluateLawSupport()).toEqual({
      supported: false,
      obstructionCode: E_DERIVATION_INCOMPATIBLE_LAW,
    });

    const matchingCompat = olderEpochRecord.evaluateLawCompatibility({
      requiredAdmissionLaw: OLDER_ADMISSION_EPOCH,
    });
    expect(matchingCompat.isCompatible).toBe(true);
    expect(olderEpochRecord.evaluateLawSupport({
      requiredAdmissionLaw: OLDER_ADMISSION_EPOCH,
    })).toEqual({
      supported: true,
      obstructionCode: null,
    });

    const olderLayoutRecord = buildRecord(DERIVED_BASIS_ADMISSION_EPOCH, DERIVATION_LAW_V7);
    expect(olderLayoutRecord.historicalVerification.isVerified).toBe(true);
    expect(olderLayoutRecord.evaluateLawCompatibility({
      requiredDerivationLaw: DERIVATION_LAW_V8,
    }).verdict).toBe('incompatible-derivation-law');
    expect(olderLayoutRecord.evaluateLawSupport({
      requiredDerivationLaw: DERIVATION_LAW_V8,
    })).toEqual({
      supported: false,
      obstructionCode: E_DERIVATION_INCOMPATIBLE_LAW,
    });

    const legacyRecord = buildRecord(HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW);
    expect(legacyRecord.historicalVerification.isVerified).toBe(false);
    expect(legacyRecord.evaluateLawSupport({
      requiredAdmissionLaw: HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW,
    })).toEqual({
      supported: false,
      obstructionCode: DerivedBasisRebuildRequiredError.CODE,
    });
  });
});
