import { describe, expect, it } from 'vitest';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import ConeBasis from '../../../../../../src/domain/services/cone/ConeBasis.ts';
import StoredConeBasis from '../../../../../../src/domain/services/cone/StoredConeBasis.ts';
import VerifiedDerivationRecord from '../../../../../../src/domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../../../../../src/domain/services/state/DerivedBasisAdmissionEpoch.ts';
import {
  buildConeDerivationRef,
  buildConeDerivationsPrefix,
  buildConeStrandsPrefix,
  validateDerivationId,
} from '../../../../../../src/domain/utils/ConeRefLayout.ts';

const REV = 'a'.repeat(40);
const PREV = 'b'.repeat(40);

describe('ConeRefLayout derivation refs and VerifiedDerivationRecord', () => {
  it('builds isolated derivation and strand prefixes and validates Git-safe derivation IDs', () => {
    expect(buildConeStrandsPrefix('events')).toBe('refs/warp/events/cone/strands/');
    expect(buildConeDerivationsPrefix('events')).toBe('refs/warp/events/cone/derivations/');
    expect(buildConeDerivationRef('events', 'cut-2026_01.a')).toBe('refs/warp/events/cone/derivations/cut-2026_01.a');
    expect(validateDerivationId('abc123')).toBe('abc123');
  });

  it.each([
    '',
    ' ',
    'a/b',
    'a..b',
    '.leading',
    'trailing.',
    'bad.lock',
    'has~tilde',
    'a'.repeat(129),
  ])('rejects invalid derivation ID %j', (bad) => {
    expect(() => validateDerivationId(bad)).toThrow(ConeRecordError);
    expect(() => buildConeDerivationRef('events', bad)).toThrow(ConeRecordError);
  });

  it('constructs a frozen record with derived accessors and validates invariants', () => {
    const stored = new StoredConeBasis(ConeBasis.empty(), REV);
    const ref = buildConeDerivationRef('events', 'd1');
    const record = new VerifiedDerivationRecord({
      lane: 'events',
      derivationId: 'd1',
      derivationRef: ref,
      stored,
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: 'cone-record-trie/7',
      predecessorRevision: PREV,
      patchesValidated: 3,
    });

    expect(Object.isFrozen(record)).toBe(true);
    expect(record.basis).toBe(stored.basis);
    expect(record.frontier).toBe(stored.basis.frontier);
    expect(record.root).toBe(stored.basis.root);
    expect(record.revision).toBe(REV);
    expect(record.ownedReferences).toBe(stored.basis.ownedReferences);
    expect(record.derivationRef).toBe(ref);
    expect(record.predecessorRevision).toBe(PREV);
    expect(record.patchesValidated).toBe(3);

    const unanchored = new VerifiedDerivationRecord({
      lane: 'events',
      derivationId: null,
      derivationRef: null,
      stored,
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: 'cone-record-trie/7',
      predecessorRevision: null,
      patchesValidated: 0,
    });
    expect(unanchored.derivationId).toBeNull();
    expect(unanchored.derivationRef).toBeNull();
  });

  it('rejects malformed constructor fields', () => {
    const stored = new StoredConeBasis(ConeBasis.empty(), REV);
    const valid = {
      lane: 'events',
      derivationId: 'd1',
      derivationRef: buildConeDerivationRef('events', 'd1'),
      stored,
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: 'cone-record-trie/7',
      predecessorRevision: null,
      patchesValidated: 0,
    };

    expect(() => new VerifiedDerivationRecord({ ...valid, admissionLaw: '' })).toThrow(ConeRecordError);
    expect(() => new VerifiedDerivationRecord({ ...valid, derivationLaw: '' })).toThrow(ConeRecordError);
    expect(() => new VerifiedDerivationRecord({ ...valid, patchesValidated: -1 })).toThrow(ConeRecordError);
    expect(() => new VerifiedDerivationRecord({ ...valid, predecessorRevision: 'not-a-sha' })).toThrow(ConeRecordError);
    expect(() => new VerifiedDerivationRecord({ ...valid, derivationRef: 'refs/warp/events/cone/derivations/other' })).toThrow(ConeRecordError);
    expect(() => new VerifiedDerivationRecord({ ...valid, derivationId: null, derivationRef: valid.derivationRef })).toThrow(ConeRecordError);
    expect(() => new VerifiedDerivationRecord({ ...valid, derivationId: 'd1', derivationRef: null })).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for non-StoredConeBasis callers
    expect(() => new VerifiedDerivationRecord({ ...valid, stored: {} })).toThrow(ConeRecordError);
  });
});
