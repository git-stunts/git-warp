import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import ConeFrontier from '../../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeOwnedReferenceMark from '../../../../../../src/domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeRoot from '../../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeWriterPosition from '../../../../../../src/domain/services/cone/ConeWriterPosition.ts';
import StoredConeBasis from '../../../../../../src/domain/services/cone/StoredConeBasis.ts';
import CausalClosureWitness, {
  E_DERIVATION_CAUSAL_GAP,
  E_DERIVATION_CAUSAL_UNWITNESSED,
} from '../../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import DerivationSupportAssessment, {
  E_DERIVATION_FRONTIER_STALE,
  E_DERIVATION_ROOT_DIVERGENCE,
  Support,
} from '../../../../../../src/domain/services/cone/recovery/DerivationSupportAssessment.ts';
import {
  E_DERIVATION_DOT_MISSING_EVIDENCE,
  E_DERIVATION_DOT_REFUTED,
} from '../../../../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import ExactDotMembershipWitness, {
  E_DERIVATION_DOT_UNWITNESSED,
} from '../../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import FrontierDerivationService from '../../../../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import HistoricalVerificationStatus from '../../../../../../src/domain/services/cone/recovery/HistoricalVerificationStatus.ts';
import { E_DERIVATION_INCOMPATIBLE_LAW } from '../../../../../../src/domain/services/cone/recovery/LawCompatibility.ts';
import VerifiedDerivationRecord from '../../../../../../src/domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import WitnessedFrontierDerivation from '../../../../../../src/domain/services/cone/recovery/WitnessedFrontierDerivation.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../../../../../src/domain/services/state/DerivedBasisAdmissionEpoch.ts';
import ObservedWriteFrontier from '../../../../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../../../../src/domain/types/ObservedWriterHead.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../../../../../src/domain/types/ops/unions.ts';
import InMemoryConeRecordStore from '../../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../../helpers/MemoryConeFeed.ts';
import coneBasisFixture from '../../../../../helpers/coneBasisFixture.ts';

const LANE = 'events';
const OTHER_ROOT_REV = 'f'.repeat(40);
const PEER_STORED_REV = 'e'.repeat(40);
const OTHER_ADMISSION_LAW = 'add-dot-ownership/99';
const OTHER_DERIVATION_LAW = 'cone-record-trie/99';

let shaCounter = 0;

function appendPatch(
  feed: MemoryConeFeed,
  spec: Readonly<{
    readonly writer: string;
    readonly lamport: number;
    readonly context: Record<string, number>;
    readonly ops: readonly PatchOp[];
    readonly observed?: readonly PatchEntry[];
  }>,
): PatchEntry {
  shaCounter += 1;
  const sha = `d${shaCounter.toString(16).padStart(39, '0')}`;
  const observedFrontier = spec.observed === undefined
    ? undefined
    : new ObservedWriteFrontier(
      LANE,
      spec.observed.map((entry) => ObservedWriterHead.fromEntry(entry.patch.writer, entry.sha, entry)),
    );
  const entry = new PatchEntry({
    sha,
    patch: new Patch({
      writer: spec.writer,
      lamport: spec.lamport,
      context: spec.context,
      ops: [...spec.ops],
      ...(observedFrontier === undefined ? {} : { observedFrontier }),
    }),
  });
  const chain = feed.chains.get(spec.writer) ?? [];
  chain.push(entry);
  feed.chains.set(spec.writer, chain);
  return entry;
}

async function deriveWitnessed(
  store: InMemoryConeRecordStore,
  feed: MemoryConeFeed,
  frontier: ReadonlyMap<string, string>,
): Promise<WitnessedFrontierDerivation> {
  const result = await new FrontierDerivationService({ lane: LANE, store, feed }).verifyWitnessedFrontier({ frontier });
  expect(result).toBeInstanceOf(WitnessedFrontierDerivation);
  if (!(result instanceof WitnessedFrontierDerivation)) {
    throw new Error('Expected WitnessedFrontierDerivation');
  }
  return result;
}

function cloneRecord(
  base: VerifiedDerivationRecord,
  overrides: Readonly<{
    readonly lane?: string;
    readonly root?: ConeRoot;
    readonly ownedReferences?: ConeOwnedReferenceMark;
    readonly admissionLaw?: string;
    readonly derivationLaw?: string;
    readonly frontier?: ConeFrontier;
  }>,
): VerifiedDerivationRecord {
  const basis = coneBasisFixture(
    overrides.root ?? base.root,
    overrides.frontier ?? base.frontier,
    overrides.ownedReferences ?? base.ownedReferences,
  );
  return new VerifiedDerivationRecord({
    lane: overrides.lane ?? base.lane,
    derivationId: null,
    derivationRef: null,
    stored: new StoredConeBasis(basis, PEER_STORED_REV),
    admissionLaw: overrides.admissionLaw ?? base.admissionLaw,
    derivationLaw: overrides.derivationLaw ?? base.derivationLaw,
    predecessorRevision: null,
    patchesValidated: base.patchesValidated,
  });
}

describe('DerivationSupportAssessment', () => {
  it('Exp 14a: refuses both historical and current reads on a torn causal frontier even when liveTips matches H_torn', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = appendPatch(feed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('n:a1', new Dot('alice', 1))],
    });
    const a2 = appendPatch(feed, {
      writer: 'alice',
      lamport: 2,
      context: { alice: 2 },
      ops: [new NodeAdd('n:a2', new Dot('alice', 2))],
      observed: [a1],
    });
    const b1 = appendPatch(feed, {
      writer: 'bob',
      lamport: 3,
      context: { alice: 2, bob: 1 },
      ops: [new NodeAdd('n:b1', new Dot('bob', 1))],
      observed: [a2],
    });

    const tornTips = new Map([['alice', a1.sha], ['bob', b1.sha]]);
    const torn = await deriveWitnessed(store, feed, tornTips);
    const assessment = Support.for(torn, tornTips);

    expect(Object.isFrozen(assessment)).toBe(true);
    expect(assessment.completeness).toBe('complete');
    expect(assessment.currency).toBe('current');
    expect(assessment.validity).toBe('verified');
    expect(assessment.lawMatch).toBe(true);
    expect(assessment.causalClosure).toBe('torn-causal-gap');
    expect(assessment.causalGaps.length).toBeGreaterThan(0);
    expect(assessment.dotMembership).toBe('verified');
    expect(assessment.disagreement).toBe('none');
    expect(assessment.obstructionCode).toBe(E_DERIVATION_CAUSAL_GAP);
    expect(assessment.supportsCurrentRead).toBe(false);
    expect(assessment.blocksAbsenceProof).toBe(true);
    expect(assessment.blocksEntityScan).toBe(true);
    expect(assessment.supportsHistoricalReadAt(torn.derivation.frontier)).toBe(false);
    expect(assessment.supportsHistoricalReadAt(tornTips)).toBe(false);
  });

  it('Exp 14b: certifies causally valid historical cuts while refusing current reads under sample-stale two-pass bracketing', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = appendPatch(feed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('n:a1', new Dot('alice', 1))],
    });
    const b1 = appendPatch(feed, {
      writer: 'bob',
      lamport: 1,
      context: { bob: 1 },
      ops: [new NodeAdd('n:b1', new Dot('bob', 1))],
    });
    const a2 = appendPatch(feed, {
      writer: 'alice',
      lamport: 2,
      context: { alice: 2 },
      ops: [new NodeAdd('n:a2', new Dot('alice', 2))],
      observed: [a1],
    });

    // T_1 captures a causally valid cut H = { alice: a1, bob: b1 }; T_2 advances alice to a2.
    const t1 = new Map([['alice', a1.sha], ['bob', b1.sha]]);
    const t2 = new Map([['alice', a2.sha], ['bob', b1.sha]]);
    const witnessed = await deriveWitnessed(store, feed, t1);

    const sampleStale = Support.for(witnessed, t1, { liveTipsAfter: t2 });
    expect(sampleStale.historicalVerification.isVerified).toBe(true);
    expect(sampleStale.lawCompatibility.verdict).toBe('compatible');
    expect(sampleStale.lawMatch).toBe(true);
    expect(sampleStale.validity).toBe('verified');
    expect(sampleStale.causalClosure).toBe('closed');
    expect(sampleStale.dotMembership).toBe('verified');
    expect(sampleStale.completeness).toBe('complete');
    expect(sampleStale.currency).toBe('sample-stale');
    expect(sampleStale.disagreement).toBe('none');
    expect(sampleStale.obstructionCode).toBe(E_DERIVATION_FRONTIER_STALE);
    expect(sampleStale.supportsCurrentRead).toBe(false);
    expect(sampleStale.blocksAbsenceProof).toBe(true);
    expect(sampleStale.blocksEntityScan).toBe(true);

    // Sharp separation: historical read succeeds at exact H (ConeFrontier or Map) and refuses mismatched frontiers.
    expect(sampleStale.supportsHistoricalReadAt(witnessed.derivation.frontier)).toBe(true);
    expect(sampleStale.supportsHistoricalReadAt(t1)).toBe(true);
    expect(sampleStale.supportsHistoricalReadAt(t2)).toBe(false);
    expect(sampleStale.supportsHistoricalReadAt(new Map([['alice', a1.sha]]))).toBe(false);
    expect(sampleStale.supportsHistoricalReadAt(ConeFrontier.empty())).toBe(false);

    // Stabilized two-pass bracketing (T_1 === T_2) certifies both historical and current reads.
    const stabilized = witnessed.assessSupport(t1, { liveTipsAfter: new Map(t1) });
    expect(stabilized).toBeInstanceOf(DerivationSupportAssessment);
    expect(stabilized.currency).toBe('current');
    expect(stabilized.obstructionCode).toBeNull();
    expect(stabilized.supportsCurrentRead).toBe(true);
    expect(stabilized.blocksAbsenceProof).toBe(false);
    expect(stabilized.blocksEntityScan).toBe(false);
    expect(stabilized.supportsHistoricalReadAt(witnessed.derivation.frontier)).toBe(true);
    expect(stabilized.supportsHistoricalReadAt(t1)).toBe(true);
  });

  it('detects root divergence and ownedReferences divergence across identical-law, identical-frontier peers', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = appendPatch(feed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('n:a1', new Dot('alice', 1))],
    });
    const tips = new Map([['alice', a1.sha]]);
    const witnessed = await deriveWitnessed(store, feed, tips);

    const diffRootPeer = cloneRecord(witnessed.derivation, { root: ConeRoot.at(OTHER_ROOT_REV) });
    const rootDiverged = Support.for(witnessed, tips, { compareWith: diffRootPeer });
    expect(rootDiverged.disagreement).toBe('incompatible-root');
    expect(rootDiverged.obstructionCode).toBe(E_DERIVATION_ROOT_DIVERGENCE);
    expect(rootDiverged.supportsHistoricalReadAt(witnessed.derivation.frontier)).toBe(false);
    expect(rootDiverged.supportsCurrentRead).toBe(false);
    expect(rootDiverged.blocksAbsenceProof).toBe(true);
    expect(rootDiverged.blocksEntityScan).toBe(true);

    // Identical root yet differing ownedReferences mark also triggers E_DERIVATION_ROOT_DIVERGENCE.
    const diffMarkRecord = cloneRecord(witnessed.derivation, { ownedReferences: ConeOwnedReferenceMark.HELD });
    const diffMarkWitnessed = new WitnessedFrontierDerivation({
      derivation: diffMarkRecord,
      causalClosure: witnessed.causalClosure,
      dotMembership: witnessed.dotMembership,
    });
    const markDiverged = Support.for(witnessed, tips, { compareWith: diffMarkWitnessed });
    expect(markDiverged.disagreement).toBe('incompatible-root');
    expect(markDiverged.obstructionCode).toBe(E_DERIVATION_ROOT_DIVERGENCE);
    expect(markDiverged.supportsHistoricalReadAt(tips)).toBe(false);
    expect(markDiverged.supportsCurrentRead).toBe(false);

    // Matching peer (identical law, frontier, root, ownedReferences) yields disagreement: 'none'.
    const matchingPeer = cloneRecord(witnessed.derivation, {});
    const matched = Support.for(witnessed, tips, { compareWith: matchingPeer });
    expect(matched.disagreement).toBe('none');
    expect(matched.obstructionCode).toBeNull();
    expect(matched.supportsCurrentRead).toBe(true);

    // Peer with different admissionLaw or derivationLaw yields 'incompatible-law'.
    const peerDiffAdmission = cloneRecord(witnessed.derivation, { admissionLaw: OTHER_ADMISSION_LAW });
    const peerDiffDerivation = cloneRecord(witnessed.derivation, { derivationLaw: OTHER_DERIVATION_LAW });
    expect(Support.for(witnessed, tips, { compareWith: peerDiffAdmission }).disagreement).toBe('incompatible-law');
    expect(Support.for(witnessed, tips, { compareWith: peerDiffDerivation }).disagreement).toBe('incompatible-law');

    // Peer with same law and different frontier yields 'divergent-frontier' (historical stays true, current is false).
    const peerDiffFrontier = cloneRecord(witnessed.derivation, { frontier: ConeFrontier.empty() });
    const divergent = Support.for(witnessed, tips, { compareWith: peerDiffFrontier });
    expect(divergent.disagreement).toBe('divergent-frontier');
    expect(divergent.obstructionCode).toBeNull();
    expect(divergent.supportsHistoricalReadAt(tips)).toBe(true);
    expect(divergent.supportsCurrentRead).toBe(false);

    // Cross-lane peer comparison throws ConeRecordError (E_CONE_RECORD_CORRUPT) even at empty frontier.
    const otherLaneRecord = cloneRecord(witnessed.derivation, { lane: 'other-lane', frontier: ConeFrontier.empty() });
    const otherLaneWitnessed = new WitnessedFrontierDerivation({
      derivation: otherLaneRecord,
      causalClosure: witnessed.causalClosure,
      dotMembership: witnessed.dotMembership,
    });
    const emptyEvents = await deriveWitnessed(store, feed, new Map());
    expect(() => Support.for(emptyEvents, new Map(), { compareWith: otherLaneRecord })).toThrowError(ConeRecordError);
    expect(() => Support.for(emptyEvents, new Map(), { compareWith: otherLaneRecord })).toThrow(
      expect.objectContaining({
        code: 'E_CONE_RECORD_CORRUPT',
        context: { subjectLane: LANE, peerLane: 'other-lane' },
      }),
    );
    expect(() => Support.for(witnessed, tips, { compareWith: otherLaneWitnessed })).toThrow(
      expect.objectContaining({
        code: 'E_CONE_RECORD_CORRUPT',
        context: { subjectLane: LANE, peerLane: 'other-lane' },
      }),
    );
  });

  it('performs zero store reads and zero patch-feed reads during Support.for() and assessSupport()', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = appendPatch(feed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('n:a1', new Dot('alice', 1))],
    });
    const b1 = appendPatch(feed, {
      writer: 'bob',
      lamport: 2,
      context: { alice: 1, bob: 1 },
      ops: [new NodeRemove('n:a1', ['alice:1'])],
      observed: [a1],
    });
    const tips = new Map([['alice', a1.sha], ['bob', b1.sha]]);
    const witnessed = await deriveWitnessed(store, feed, tips);

    const readsBefore = store.recordReads;
    const rangesBefore = feed.ranges.length;
    const readRecordsSpy = vi.spyOn(store, 'readRecords');
    const walkFamilySpy = vi.spyOn(store, 'walkFamily');
    const readBasisSpy = vi.spyOn(store, 'readBasis');
    const readBasisAtSpy = vi.spyOn(store, 'readBasisAt');
    const writerTipsSpy = vi.spyOn(feed, 'writerTips');
    const patchAtSpy = vi.spyOn(feed, 'patchAt');
    const patchesAfterSpy = vi.spyOn(feed, 'patchesAfter');
    const visitSpy = vi.spyOn(feed, 'visitPatchesAfter');

    const viaSupport = Support.for(witnessed, tips, { compareWith: witnessed });
    const viaMethod = witnessed.assessSupport(tips, { liveTipsAfter: tips });

    expect(viaSupport.supportsCurrentRead).toBe(true);
    expect(viaMethod.supportsCurrentRead).toBe(true);
    expect(store.recordReads).toBe(readsBefore);
    expect(feed.ranges.length).toBe(rangesBefore);
    expect(readRecordsSpy).not.toHaveBeenCalled();
    expect(walkFamilySpy).not.toHaveBeenCalled();
    expect(readBasisSpy).not.toHaveBeenCalled();
    expect(readBasisAtSpy).not.toHaveBeenCalled();
    expect(writerTipsSpy).not.toHaveBeenCalled();
    expect(patchAtSpy).not.toHaveBeenCalled();
    expect(patchesAfterSpy).not.toHaveBeenCalled();
    expect(visitSpy).not.toHaveBeenCalled();
  });

  it('handles bare VerifiedDerivationRecord fail-closed defaults, witness overrides, and dot-membership obstructions', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = appendPatch(feed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('n:a1', new Dot('alice', 1))],
    });
    const a2 = appendPatch(feed, {
      writer: 'alice',
      lamport: 2,
      context: { alice: 3 },
      ops: [new NodeAdd('n:a3', new Dot('alice', 3))],
      observed: [a1],
    });
    const z1 = appendPatch(feed, {
      writer: 'zane',
      lamport: 3,
      context: { alice: 2 },
      ops: [new NodeRemove('n:target', ['alice:2'])],
      observed: [a2],
    });
    const tips = new Map([['alice', a2.sha], ['zane', z1.sha]]);
    const witnessed = await deriveWitnessed(store, feed, tips);

    // Bare VerifiedDerivationRecord defaults to unwitnessed causal & dot witnesses (fail-closed).
    const bareDefault = Support.for(witnessed.derivation, tips);
    expect(bareDefault.causalClosure).toBe('unwitnessed');
    expect(bareDefault.dotMembership).toBe('unwitnessed');
    expect(bareDefault.obstructionCode).toBe(E_DERIVATION_CAUSAL_UNWITNESSED);
    expect(bareDefault.supportsHistoricalReadAt(tips)).toBe(false);
    expect(bareDefault.supportsCurrentRead).toBe(false);

    // Closed causal witness + unwitnessed dot witness surfaces E_DERIVATION_DOT_UNWITNESSED.
    const unwitnessedDot = Support.for(witnessed.derivation, tips, {
      causalClosure: witnessed.causalClosure,
    });
    expect(unwitnessedDot.causalClosure).toBe('closed');
    expect(unwitnessedDot.dotMembership).toBe('unwitnessed');
    expect(unwitnessedDot.obstructionCode).toBe(E_DERIVATION_DOT_UNWITNESSED);
    expect(unwitnessedDot.supportsHistoricalReadAt(tips)).toBe(false);

    // Positively refuted dot against live tips surfaces E_DERIVATION_DOT_REFUTED.
    const refuted = Support.for(witnessed, tips);
    expect(refuted.dotMembership).toBe('positively-refuted');
    expect(refuted.dotDiscrepancies).toHaveLength(1);
    expect(refuted.obstructionCode).toBe(E_DERIVATION_DOT_REFUTED);
    expect(refuted.supportsHistoricalReadAt(tips)).toBe(false);

    // Same unresolved witness offline surfaces missing-evidence (E_DERIVATION_DOT_MISSING_EVIDENCE).
    const missingEvidence = Support.for(witnessed.derivation, null, {
      causalClosure: witnessed.causalClosure,
      dotMembership: witnessed.dotMembership,
    });
    expect(missingEvidence.currency).toBe('unestablished');
    expect(missingEvidence.dotMembership).toBe('missing-evidence');
    expect(missingEvidence.obstructionCode).toBe(E_DERIVATION_DOT_MISSING_EVIDENCE);
    expect(missingEvidence.supportsHistoricalReadAt(tips)).toBe(false);
  });

  it('enforces law compatibility, unverified historical status, and obstruction precedence', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = appendPatch(feed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('n:a1', new Dot('alice', 1))],
    });
    const tips = new Map([['alice', a1.sha]]);
    const witnessed = await deriveWitnessed(store, feed, tips);

    // Incompatible requiredAdmissionLaw.
    const badAdmission = Support.for(witnessed, tips, { requiredAdmissionLaw: OTHER_ADMISSION_LAW });
    expect(badAdmission.lawCompatibility.verdict).toBe('incompatible-admission-law');
    expect(badAdmission.lawMatch).toBe(false);
    expect(badAdmission.validity).toBe('refused');
    expect(badAdmission.disagreement).toBe('incompatible-law');
    expect(badAdmission.obstructionCode).toBe(E_DERIVATION_INCOMPATIBLE_LAW);
    expect(badAdmission.supportsHistoricalReadAt(tips)).toBe(false);
    expect(badAdmission.supportsCurrentRead).toBe(false);

    // Incompatible requiredDerivationLaw.
    const badDerivation = Support.for(witnessed, tips, { requiredDerivationLaw: OTHER_DERIVATION_LAW });
    expect(badDerivation.lawCompatibility.verdict).toBe('incompatible-derivation-law');
    expect(badDerivation.lawMatch).toBe(false);
    expect(badDerivation.validity).toBe('refused');
    expect(badDerivation.disagreement).toBe('incompatible-law');
    expect(badDerivation.obstructionCode).toBe(E_DERIVATION_INCOMPATIBLE_LAW);

    // Compatible explicit laws with unverified historicalVerification override.
    const unverifiedStatus = HistoricalVerificationStatus.unverified(DERIVED_BASIS_ADMISSION_EPOCH);
    const unverified = Support.for(witnessed, tips, { historicalVerification: unverifiedStatus });
    expect(unverified.historicalVerification.equals(unverifiedStatus)).toBe(true);
    expect(unverified.lawMatch).toBe(true);
    expect(unverified.validity).toBe('refused');
    expect(unverified.disagreement).toBe('none');
    expect(unverified.obstructionCode).toBe(DerivedBasisRebuildRequiredError.CODE);
    expect(unverified.supportsHistoricalReadAt(tips)).toBe(false);

    // Mismatched historicalVerification.recordedAdmissionLaw is rejected by LawCompatibility.evaluateSupport.
    expect(() => Support.for(witnessed, tips, {
      historicalVerification: HistoricalVerificationStatus.verified(OTHER_ADMISSION_LAW),
    })).toThrow(ConeRecordError);

    // Precedence: incompatible-root beats unverified historical verification and causal/dot obstructions.
    const diffRoot = cloneRecord(witnessed.derivation, { root: ConeRoot.at(OTHER_ROOT_REV) });
    const rootBeatsAll = Support.for(witnessed.derivation, tips, {
      historicalVerification: unverifiedStatus,
      compareWith: diffRoot,
    });
    expect(rootBeatsAll.disagreement).toBe('incompatible-root');
    expect(rootBeatsAll.obstructionCode).toBe(E_DERIVATION_ROOT_DIVERGENCE);
  });

  it('partitions covered, uncovered, stale, and removed writers across liveTips, null offline, and targetFrontier', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = appendPatch(feed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('n:a1', new Dot('alice', 1))],
    });
    const a2 = appendPatch(feed, {
      writer: 'alice',
      lamport: 2,
      context: { alice: 2 },
      ops: [new NodeAdd('n:a2', new Dot('alice', 2))],
      observed: [a1],
    });
    const b1 = appendPatch(feed, {
      writer: 'bob',
      lamport: 1,
      context: { bob: 1 },
      ops: [new NodeAdd('n:b1', new Dot('bob', 1))],
    });
    const c1 = appendPatch(feed, {
      writer: 'carol',
      lamport: 1,
      context: { carol: 1 },
      ops: [new NodeAdd('n:c1', new Dot('carol', 1))],
    });

    const baseTips = new Map([['alice', a1.sha], ['bob', b1.sha]]);
    const witnessed = await deriveWitnessed(store, feed, baseTips);

    // Offline (liveTips === null): unestablished currency, complete coverage, null obstruction, historical OK, current refused.
    const offline = Support.for(witnessed, null);
    expect(offline.currency).toBe('unestablished');
    expect(offline.completeness).toBe('complete');
    expect(offline.coveredWriters).toEqual(['alice', 'bob']);
    expect(offline.uncoveredWriters).toEqual([]);
    expect(offline.staleWriters).toEqual([]);
    expect(offline.removedWriters).toEqual([]);
    expect(offline.obstructionCode).toBeNull();
    expect(offline.supportsHistoricalReadAt(baseTips)).toBe(true);
    expect(offline.supportsCurrentRead).toBe(false);

    // Uncovered writers (sorted) -> incomplete-uncovered-writers + E_DERIVED_BASIS_REBUILD_REQUIRED.
    const withUncovered = Support.for(witnessed, new Map([
      ['zoe', c1.sha],
      ['alice', a1.sha],
      ['bob', b1.sha],
      ['carol', c1.sha],
    ]));
    expect(withUncovered.completeness).toBe('incomplete-uncovered-writers');
    expect(withUncovered.currency).toBe('historical');
    expect(withUncovered.uncoveredWriters).toEqual(['carol', 'zoe']);
    expect(withUncovered.obstructionCode).toBe(DerivedBasisRebuildRequiredError.CODE);
    expect(withUncovered.supportsHistoricalReadAt(baseTips)).toBe(true);
    expect(withUncovered.supportsCurrentRead).toBe(false);

    // Stale writers -> incomplete-stale-writers + E_DERIVATION_FRONTIER_STALE.
    const withStale = Support.for(witnessed, new Map([['alice', a2.sha], ['bob', b1.sha]]));
    expect(withStale.completeness).toBe('incomplete-stale-writers');
    expect(withStale.currency).toBe('historical');
    expect(withStale.staleWriters).toEqual([{
      writer: 'alice',
      coveredSha: a1.sha,
      observedSha: a2.sha,
    }]);
    expect(Object.isFrozen(withStale.staleWriters[0])).toBe(true);
    expect(withStale.obstructionCode).toBe(E_DERIVATION_FRONTIER_STALE);
    expect(withStale.supportsHistoricalReadAt(baseTips)).toBe(true);
    expect(withStale.supportsCurrentRead).toBe(false);

    // Removed writers -> incomplete-removed-writers + divergent-frontier + E_DERIVED_BASIS_REBUILD_REQUIRED.
    const withRemoved = Support.for(witnessed, new Map([['alice', a1.sha]]));
    expect(withRemoved.completeness).toBe('incomplete-removed-writers');
    expect(withRemoved.currency).toBe('historical');
    expect(withRemoved.removedWriters).toEqual(['bob']);
    expect(withRemoved.disagreement).toBe('divergent-frontier');
    expect(withRemoved.obstructionCode).toBe(DerivedBasisRebuildRequiredError.CODE);
    expect(withRemoved.supportsHistoricalReadAt(baseTips)).toBe(true);
    expect(withRemoved.supportsCurrentRead).toBe(false);

    // Explicit targetFrontier accepts both ConeFrontier and Map.
    const targetConeFrontier = new ConeFrontier(new Map([
      ['alice', new ConeWriterPosition(a2.sha, 2)],
      ['bob', new ConeWriterPosition(b1.sha, 1)],
    ]));
    const viaConeTarget = Support.for(witnessed, baseTips, { targetFrontier: targetConeFrontier });
    expect(viaConeTarget.completeness).toBe('incomplete-stale-writers');
    expect(viaConeTarget.currency).toBe('current');
    expect(viaConeTarget.supportsCurrentRead).toBe(false);

    const viaMapTarget = Support.for(witnessed, null, {
      targetFrontier: new Map([['alice', a1.sha], ['bob', b1.sha], ['carol', c1.sha]]),
    });
    expect(viaMapTarget.completeness).toBe('incomplete-uncovered-writers');
    expect(viaMapTarget.uncoveredWriters).toEqual(['carol']);
    expect(viaMapTarget.currency).toBe('unestablished');
  });

  it('enforces runtime instanceof guards on subject, liveTips, options, and supportsHistoricalReadAt', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = appendPatch(feed, {
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('n:a1', new Dot('alice', 1))],
    });
    const tips = new Map([['alice', a1.sha]]);
    const witnessed = await deriveWitnessed(store, feed, tips);

    // @ts-expect-error runtime guard for non-subject caller
    expect(() => Support.for({}, tips)).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for non-Map liveTips
    expect(() => Support.for(witnessed, {})).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for invalid compareWith
    expect(() => Support.for(witnessed, tips, { compareWith: {} })).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for invalid targetFrontier
    expect(() => Support.for(witnessed, tips, { targetFrontier: {} })).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for invalid liveTipsAfter
    expect(() => Support.for(witnessed, tips, { liveTipsAfter: {} })).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for invalid historicalVerification
    expect(() => Support.for(witnessed, tips, { historicalVerification: {} })).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for invalid causalClosure
    expect(() => Support.for(witnessed, tips, { causalClosure: {} })).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for invalid dotMembership
    expect(() => Support.for(witnessed, tips, { dotMembership: {} })).toThrow(ConeRecordError);

    const sound = Support.for(witnessed, tips);
    // @ts-expect-error runtime guard for invalid frontier on sound assessment
    expect(() => sound.supportsHistoricalReadAt({})).toThrow(ConeRecordError);

    const unsound = Support.for(witnessed.derivation, tips);
    // @ts-expect-error runtime guard for invalid frontier even when historically unsound
    expect(() => unsound.supportsHistoricalReadAt({})).toThrow(ConeRecordError);
  });
});
