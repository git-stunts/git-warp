import { describe, expect, it, vi } from 'vitest';
import Coordinate from '../../../../../../src/domain/api/Coordinate.ts';
import ReadBudget from '../../../../../../src/domain/api/ReadBudget.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import HistoricalBasisUnavailableError, {
  E_HISTORICAL_BASIS_UNAVAILABLE,
} from '../../../../../../src/domain/errors/HistoricalBasisUnavailableError.ts';
import PersistenceError from '../../../../../../src/domain/errors/PersistenceError.ts';
import ConeBasisHead from '../../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeFrontier from '../../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeWriterPosition from '../../../../../../src/domain/services/cone/ConeWriterPosition.ts';
import CausalClosureWitness from '../../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import ExactDotMembershipWitness from '../../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import FrontierDerivationService from '../../../../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import HistoricalBasisResolver from '../../../../../../src/domain/services/cone/recovery/HistoricalBasisResolver.ts';
import HistoricalVerificationStatus from '../../../../../../src/domain/services/cone/recovery/HistoricalVerificationStatus.ts';
import VerifiedDerivationRecord from '../../../../../../src/domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import WitnessedFrontierDerivation from '../../../../../../src/domain/services/cone/recovery/WitnessedFrontierDerivation.ts';
import ObservationAttemptId from '../../../../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationBindings from '../../../../../../src/domain/services/custody/ObservationBindings.ts';
import ObservationBudget from '../../../../../../src/domain/services/custody/ObservationBudget.ts';
import ObservationCoordinate from '../../../../../../src/domain/services/custody/ObservationCoordinate.ts';
import ObservationDependencyClaim from '../../../../../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationDigest from '../../../../../../src/domain/services/custody/ObservationDigest.ts';
import ObservationPreparation from '../../../../../../src/domain/services/custody/ObservationPreparation.ts';
import ObservationQuestion from '../../../../../../src/domain/services/custody/ObservationQuestion.ts';
import ObservationRecord from '../../../../../../src/domain/services/custody/ObservationRecord.ts';
import ObservationUnavailable from '../../../../../../src/domain/services/custody/ObservationUnavailable.ts';
import ResolvedObservation from '../../../../../../src/domain/services/custody/ResolvedObservation.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../../../../../src/domain/services/state/DerivedBasisAdmissionEpoch.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import { buildConeDerivationRef } from '../../../../../../src/domain/utils/ConeRefLayout.ts';
import InMemoryConeRecordStore from '../../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';
const DIGEST = new ObservationDigest('a'.repeat(64));
const ATTEMPT = new ObservationAttemptId('b'.repeat(32));
const COORD_TEXT = new ObservationCoordinate({ attemptId: ATTEMPT, binding: DIGEST, record: DIGEST }).toString();

function resolvedFor(basisRevision: string): ResolvedObservation {
  const preparation = new ObservationPreparation(ATTEMPT, new ObservationBindings({
    basis: basisRevision,
    observer: 'person:reader',
    question: new ObservationQuestion('node.presence/v1', 1),
    purpose: 'tasks:display/v1',
    budget: new ObservationBudget(ReadBudget.of({ records: 1, bytes: 1024, work: 1 })),
    evidence: [],
    dependencies: ObservationDependencyClaim.NONE,
    writePremise: null,
  }));
  const record = new ObservationRecord({
    preparation: DIGEST,
    support: DIGEST,
    core: DIGEST,
    publication: null,
  });
  return new ResolvedObservation({ preparation, record, core: new Uint8Array([1]) });
}

describe('HistoricalBasisResolver', () => {
  it('resolves Coordinate, revision, derivationId, and Verified/Witnessed derivations in O(1) without touching writerTips or patchesAfter', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = feed.append('alice', [new NodeAdd('task:1', new Dot('alice', 1))]);
    const service = new FrontierDerivationService({ lane: LANE, store, feed });
    const witnessed = await service.verifyWitnessedFrontier({ frontier: new Map([['alice', a1.sha]]) });
    if (!(witnessed instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    const stored = witnessed.derivation.stored;
    store.recordLaneRevision(LANE, stored.revision);
    const refs = new Map([[buildConeDerivationRef(LANE, 'd1'), stored.revision]]);

    const tipsSpy = vi.spyOn(feed, 'writerTips');
    const patchesSpy = vi.spyOn(feed, 'patchesAfter');
    const visitSpy = vi.spyOn(feed, 'visitPatchesAfter');

    const resolver = new HistoricalBasisResolver({
      lane: LANE,
      store,
      custody: { resolve: async () => resolvedFor(stored.revision) },
      readDerivationRef: async (ref) => refs.get(ref) ?? null,
      verifyLaneRevision: async (lane, rev) => store.hasLaneRevision(lane, rev),
    });

    // R-32: Custom non-Map ReadonlyMap wrapper works on witnessed historical targets.
    const backing = new Map([['alice', a1.sha]]);
    const customMap: ReadonlyMap<string, string> = {
      get size() { return backing.size; },
      entries: () => backing.entries(),
      forEach: (cb) => { backing.forEach(cb); },
      get: (k) => backing.get(k),
      has: (k) => backing.has(k),
      keys: () => backing.keys(),
      values: () => backing.values(),
      [Symbol.iterator]: () => backing[Symbol.iterator](),
    };

    expect(await resolver.fromCoordinate(Coordinate.parse(COORD_TEXT))).toBe(stored);
    expect(await resolver.fromCoordinate(COORD_TEXT)).toBe(stored);
    expect(await resolver.fromRevision(stored.revision)).toBe(stored);
    expect(await resolver.fromDerivationId('d1')).toBe(stored);
    expect(resolver.fromVerifiedDerivation(witnessed)).toBe(stored);
    expect(resolver.fromVerifiedDerivation(witnessed, new Map([['alice', a1.sha]]))).toBe(stored);
    expect(resolver.fromVerifiedDerivation(witnessed, customMap)).toBe(stored);
    expect(resolver.fromVerifiedDerivation(witnessed.derivation)).toBe(stored);
    expect(resolver.fromVerifiedDerivation(witnessed.derivation, witnessed.derivation.frontier)).toBe(stored);
    expect(resolver.fromVerifiedDerivation(witnessed.derivation, new Map([['alice', a1.sha]]))).toBe(stored);

    // R-32: Cross-lane direct fromRevision fails closed with unproven-lane-revision.
    const otherLaneResolver = new HistoricalBasisResolver({
      lane: 'other-lane', store, verifyLaneRevision: async (lane, rev) => store.hasLaneRevision(lane, rev),
    });
    await expect(otherLaneResolver.fromRevision(stored.revision)).rejects.toMatchObject({
      code: E_HISTORICAL_BASIS_UNAVAILABLE, lane: 'other-lane', revision: stored.revision, reason: 'unproven-lane-revision',
    });
    await expect(new HistoricalBasisResolver({ lane: LANE, store }).fromRevision(stored.revision)).rejects.toMatchObject({
      code: E_HISTORICAL_BASIS_UNAVAILABLE, lane: LANE, revision: stored.revision, reason: 'unproven-lane-revision',
    });

    expect(tipsSpy).not.toHaveBeenCalled();
    expect(patchesSpy).not.toHaveBeenCalled();
    expect(visitSpy).not.toHaveBeenCalled();
  });

  it('fails closed with HistoricalBasisUnavailableError on missing custody, refs, revisions, objects, or mismatched frontiers', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = feed.append('alice', [new NodeAdd('task:1', new Dot('alice', 1))]);
    const service = new FrontierDerivationService({ lane: LANE, store, feed });
    const witnessed = await service.verifyWitnessedFrontier({ frontier: new Map([['alice', a1.sha]]) });
    if (!(witnessed instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }

    // Without custody or derivation ref reader configured.
    const minimal = new HistoricalBasisResolver({ lane: LANE, store });
    await expect(minimal.fromCoordinate(Coordinate.parse(COORD_TEXT))).rejects.toMatchObject({
      code: E_HISTORICAL_BASIS_UNAVAILABLE,
      lane: LANE,
      coordinate: COORD_TEXT,
      reason: 'custody-unavailable',
    });
    await expect(minimal.fromCoordinate('not-a-coordinate')).rejects.toMatchObject({
      code: E_HISTORICAL_BASIS_UNAVAILABLE,
      reason: 'invalid-coordinate',
    });
    // @ts-expect-error runtime guard for invalid coordinate type
    await expect(minimal.fromCoordinate(123)).rejects.toThrow(ConeRecordError);
    await expect(minimal.fromDerivationId('d1')).rejects.toMatchObject({
      code: E_HISTORICAL_BASIS_UNAVAILABLE,
      derivationId: 'd1',
      reason: 'derivation-ref-reader-unavailable',
    });
    await expect(minimal.fromRevision('not-hex')).rejects.toMatchObject({
      code: E_HISTORICAL_BASIS_UNAVAILABLE,
      reason: 'invalid-revision',
    });

    // Custody returns ObservationUnavailable; derivation ref missing; store throws E_MISSING_OBJECT / E_REF_NOT_FOUND.
    const unavailableResolver = new HistoricalBasisResolver({
      lane: LANE,
      store,
      custody: { resolve: async () => new ObservationUnavailable('not-retained') },
      readDerivationRef: async () => null,
    });
    await expect(unavailableResolver.fromCoordinate(Coordinate.parse(COORD_TEXT))).rejects.toMatchObject({
      code: E_HISTORICAL_BASIS_UNAVAILABLE,
      reason: 'not-retained',
    });
    await expect(unavailableResolver.fromDerivationId('missing')).rejects.toMatchObject({
      code: E_HISTORICAL_BASIS_UNAVAILABLE,
      reason: 'derivation-ref-missing',
    });

    const missingObjectStore = {
      readBasisAt: async () => { throw new PersistenceError('missing tree', PersistenceError.E_MISSING_OBJECT); },
    };
    const missingRefStore = {
      readBasisAt: async () => { throw new PersistenceError('missing ref', PersistenceError.E_REF_NOT_FOUND); },
    };
    const ioErrorStore = {
      readBasisAt: async () => { throw new PersistenceError('io error', PersistenceError.E_REF_IO); },
    };
    const preEpochStore = {
      readBasisAt: async () => { throw new DerivedBasisRebuildRequiredError(ConeBasisHead.forLane(LANE).ref()); },
    };
    const allowLane = async () => true;
    await expect(new HistoricalBasisResolver({ lane: LANE, store: missingObjectStore, verifyLaneRevision: allowLane }).fromRevision('a'.repeat(40)))
      .rejects.toThrow(HistoricalBasisUnavailableError);
    await expect(new HistoricalBasisResolver({ lane: LANE, store: missingRefStore, verifyLaneRevision: allowLane }).fromRevision('a'.repeat(40)))
      .rejects.toMatchObject({ code: E_HISTORICAL_BASIS_UNAVAILABLE, reason: PersistenceError.E_REF_NOT_FOUND });
    await expect(new HistoricalBasisResolver({ lane: LANE, store: ioErrorStore, verifyLaneRevision: allowLane }).fromRevision('a'.repeat(40)))
      .rejects.toMatchObject({ code: PersistenceError.E_REF_IO });
    await expect(new HistoricalBasisResolver({ lane: LANE, store: preEpochStore, verifyLaneRevision: allowLane }).fromRevision('a'.repeat(40)))
      .rejects.toThrow(DerivedBasisRebuildRequiredError);

    // VerifiedDerivationRecord / WitnessedFrontierDerivation checks.
    const otherFrontier = ConeFrontier.empty().advanced('alice', new ConeWriterPosition('f'.repeat(40), 9));
    expect(() => minimal.fromVerifiedDerivation(witnessed, otherFrontier)).toThrow(HistoricalBasisUnavailableError);
    expect(() => minimal.fromVerifiedDerivation(witnessed.derivation, otherFrontier)).toThrow(HistoricalBasisUnavailableError);
    expect(() => minimal.fromVerifiedDerivation(witnessed.derivation, new Map([['bob', 'f'.repeat(40)]])))
      .toThrow(HistoricalBasisUnavailableError);

    // Unwitnessed WitnessedFrontierDerivation fails closed with witness obstruction code.
    const unwitnessed = new WitnessedFrontierDerivation({
      derivation: witnessed.derivation,
      causalClosure: CausalClosureWitness.unwitnessed(),
      dotMembership: ExactDotMembershipWitness.unwitnessed(),
    });
    expect(() => minimal.fromVerifiedDerivation(unwitnessed)).toThrow(HistoricalBasisUnavailableError);

    // Legacy-unverified and non-current-epoch VerifiedDerivationRecords throw DerivedBasisRebuildRequiredError.
    const legacyRecord = new VerifiedDerivationRecord({
      lane: LANE,
      derivationId: null,
      derivationRef: null,
      stored: witnessed.derivation.stored,
      admissionLaw: HistoricalVerificationStatus.LEGACY_UNVERIFIED_ADMISSION_LAW,
      derivationLaw: store.recordLayout().trim(),
      predecessorRevision: null,
      patchesValidated: 1,
    });
    expect(() => minimal.fromVerifiedDerivation(legacyRecord)).toThrow(DerivedBasisRebuildRequiredError);

    const preEpochRecord = new VerifiedDerivationRecord({
      lane: LANE,
      derivationId: null,
      derivationRef: null,
      stored: witnessed.derivation.stored,
      admissionLaw: 'pre-epoch/0',
      derivationLaw: store.recordLayout().trim(),
      predecessorRevision: null,
      patchesValidated: 1,
    });
    expect(() => minimal.fromVerifiedDerivation(preEpochRecord)).toThrow(DerivedBasisRebuildRequiredError);

    // Wrong lane or non-derivation throws ConeRecordError.
    const otherLaneRecord = new VerifiedDerivationRecord({
      lane: 'other',
      derivationId: null,
      derivationRef: null,
      stored: witnessed.derivation.stored,
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: store.recordLayout().trim(),
      predecessorRevision: null,
      patchesValidated: 1,
    });
    expect(() => minimal.fromVerifiedDerivation(otherLaneRecord)).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for invalid derivation subject
    expect(() => minimal.fromVerifiedDerivation({})).toThrow(ConeRecordError);

    const plainError = new HistoricalBasisUnavailableError({ lane: LANE });
    expect(plainError.coordinate).toBeNull();
    expect(plainError.revision).toBeNull();
    expect(plainError.derivationId).toBeNull();
    expect(plainError.reason).toBeNull();
  });
});
