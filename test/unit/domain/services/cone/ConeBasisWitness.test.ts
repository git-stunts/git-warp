import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import PersistenceError from '../../../../../src/domain/errors/PersistenceError.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../../../src/domain/errors/RecoveryBudgetError.ts';
import AttachmentKey from '../../../../../src/domain/graph/AttachmentKey.ts';
import EdgeRecord from '../../../../../src/domain/graph/EdgeRecord.ts';
import NodeRecord from '../../../../../src/domain/graph/NodeRecord.ts';
import GraphIdentity from '../../../../../src/domain/graph/reference/GraphIdentity.ts';
import OwnedReferenceActivation from '../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import CapturedConeBasis from '../../../../../src/domain/services/cone/CapturedConeBasis.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeBasisWitness, { compareUnresolvedDotClaims } from '../../../../../src/domain/services/cone/ConeBasisWitness.ts';
import ConeFrontier from '../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeIngest from '../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeObstruction from '../../../../../src/domain/services/cone/ConeObstruction.ts';
import ConeRecoveryObstruction from '../../../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeWriterPosition from '../../../../../src/domain/services/cone/ConeWriterPosition.ts';
import LaneConeScope from '../../../../../src/domain/services/cone/LaneConeScope.ts';
import CapturedWorldlineAcquirer from '../../../../../src/domain/services/cone/recovery/CapturedWorldlineAcquirer.ts';
import CausalClosureWitness, { E_DERIVATION_CAUSAL_GAP } from '../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import {
  extendBasisWitness,
  projectBasisWitness,
  reconstructCausalClosure,
  reconstructExactDotMembership,
} from '../../../../../src/domain/services/cone/recovery/ConeBasisWitnessExtension.ts';
import ConeDotPageUnavailableObstruction from '../../../../../src/domain/services/cone/recovery/ConeDotPageUnavailableObstruction.ts';
import CurrentObservationAcquirer from '../../../../../src/domain/services/cone/recovery/CurrentObservationAcquirer.ts';
import DotMembershipAssessment, { E_DERIVATION_DOT_REFUTED } from '../../../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import ExactDotMembershipWitness from '../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import FrontierDerivationService from '../../../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import HistoricalPatchUnavailableObstruction from '../../../../../src/domain/services/cone/recovery/HistoricalPatchUnavailableObstruction.ts';
import type { PersistedDotRequirementFields } from '../../../../../src/domain/services/cone/recovery/PersistedDotRequirement.ts';
import type { PersistedLamportRequirementFields } from '../../../../../src/domain/services/cone/recovery/PersistedLamportRequirement.ts';
import type { UnresolvedDotClaimFields } from '../../../../../src/domain/services/cone/recovery/UnresolvedDotClaim.ts';
import WitnessedFrontierDerivation from '../../../../../src/domain/services/cone/recovery/WitnessedFrontierDerivation.ts';
import ObservedWriteFrontier from '../../../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../../../src/domain/types/ObservedWriterHead.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import ReferenceAttach from '../../../../../src/domain/types/ops/ReferenceAttach.ts';
import { EventId } from '../../../../../src/domain/utils/EventId.ts';
import nodeCrypto from '../../../../../src/infrastructure/adapters/NodeCryptoSingleton.ts';
import { owned } from '../../../../helpers/graphReferenceFixtures.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);
const OPEN_ADMISSION = ReferenceAdmissionPolicy.of(OwnedReferenceActivation.forState({ open: true }));

function pushPatch(feed: MemoryConeFeed, patch: Patch): PatchEntry {
  const chain = feed.chains.get(patch.writer) ?? [];
  const seq = chain.length + 1 + feed.chains.size * 100;
  const sha = `${patch.writer.charCodeAt(0).toString(16)}${seq.toString(16).padStart(38, '0')}`;
  const entry = new PatchEntry({ patch, sha });
  chain.push(entry);
  feed.chains.set(patch.writer, chain);
  return entry;
}

function claim(overrides: Partial<UnresolvedDotClaimFields> = {}): UnresolvedDotClaimFields {
  return {
    patchSha: SHA_B,
    patchWriter: 'bob',
    writer: 'alice',
    counter: 1,
    target: { kind: 'set', set: 'node' },
    intrinsicFinding: 'absent-in-cut',
    witnessedInSet: null,
    ...overrides,
  };
}

function dotReq(overrides: Partial<PersistedDotRequirementFields> = {}): PersistedDotRequirementFields {
  return {
    writer: 'alice',
    required: 3,
    clockKind: 'dot',
    patchSha: SHA_B,
    patchWriter: 'bob',
    ...overrides,
  };
}

function lamportReq(overrides: Partial<PersistedLamportRequirementFields> = {}): PersistedLamportRequirementFields {
  return {
    writer: 'alice',
    required: 4,
    patchSha: SHA_B,
    patchWriter: 'bob',
    ...overrides,
  };
}

describe('ConeBasisWitness construction, canonicalization, and validation (#1501)', () => {
  it('canonicalizes maps and arrays in deterministic order, freezes deeply, and evaluates structural equality', () => {
    const empty = ConeBasisWitness.empty();
    expect(empty.witnessedClockCounters.size).toBe(0);
    expect(empty.mintedMaxDots.size).toBe(0);
    expect(empty.unresolvedDotClaims).toEqual([]);
    expect(empty.unsatisfiedDotRequirements).toEqual([]);
    expect(empty.unsatisfiedLamportRequirements).toEqual([]);
    expect(Object.isFrozen(empty)).toBe(true);
    expect(empty.equals(ConeBasisWitness.empty())).toBe(true);
    // @ts-expect-error Exercise non-instance equality rejection.
    expect(empty.equals({})).toBe(false);

    const claimNode = claim({ counter: 1, target: { kind: 'set', set: 'node' }, patchSha: SHA_B });
    const claimNodeEarlierSha = claim({ counter: 1, target: { kind: 'set', set: 'node' }, patchSha: SHA_A });
    const claimNodeClosure = claim({ counter: 1, target: { kind: 'owner-closure', sets: ['node', 'edge'] }, patchSha: SHA_C });
    const claimWrong = claim({
      counter: 2, target: { kind: 'set', set: 'edge' }, intrinsicFinding: 'wrong-or-set', witnessedInSet: 'node',
    });
    const claimClosure = claim({
      counter: 3, target: { kind: 'owner-closure', sets: ['node', 'edge'] },
    });
    const claimOtherPatchWriter = claim({ patchWriter: 'alice', writer: 'bob', counter: 1 });
    const claimOtherTargetWriter = claim({ patchWriter: 'bob', writer: 'carol', counter: 1 });
    const dotA = dotReq({ writer: 'bob', required: 2, clockKind: 'legacy-watermark', patchSha: SHA_B, patchWriter: 'carol' });
    const dotB = dotReq({ writer: 'alice', required: 2, clockKind: 'dot', patchSha: SHA_A, patchWriter: 'bob' });
    const dotC = dotReq({ writer: 'alice', required: 2, clockKind: 'legacy-watermark', patchSha: SHA_A, patchWriter: 'bob' });
    const dotD = dotReq({ writer: 'alice', required: 2, clockKind: 'dot', patchSha: SHA_C, patchWriter: 'bob' });
    const dotE = dotReq({ writer: 'alice', required: 2, clockKind: 'dot', patchSha: SHA_A, patchWriter: 'carol' });
    const dotF = dotReq({ writer: 'alice', required: 5, clockKind: 'dot', patchSha: SHA_A, patchWriter: 'bob' });
    const lampA = lamportReq({ writer: 'bob', required: 2, patchSha: SHA_B, patchWriter: 'carol' });
    const lampB = lamportReq({ writer: 'alice', required: 2, patchSha: SHA_A, patchWriter: 'bob' });
    const lampC = lamportReq({ writer: 'alice', required: 2, patchSha: SHA_C, patchWriter: 'bob' });
    const lampD = lamportReq({ writer: 'alice', required: 2, patchSha: SHA_A, patchWriter: 'carol' });
    const lampE = lamportReq({ writer: 'alice', required: 6, patchSha: SHA_A, patchWriter: 'bob' });

    const left = new ConeBasisWitness({
      witnessedClockCounters: new Map([['bob', 2], ['alice', 3]]),
      mintedMaxDots: new Map([['bob', 1], ['alice', 2]]),
      unresolvedDotClaims: [claimOtherTargetWriter, claimClosure, claimWrong, claimNode, claimNodeClosure, claimNodeEarlierSha, claimOtherPatchWriter],
      unsatisfiedDotRequirements: [dotA, dotF, dotE, dotD, dotC, dotB],
      unsatisfiedLamportRequirements: [lampA, lampE, lampD, lampC, lampB],
    });
    const right = new ConeBasisWitness({
      witnessedClockCounters: new Map([['alice', 3], ['bob', 2]]),
      mintedMaxDots: new Map([['alice', 2], ['bob', 1]]),
      unresolvedDotClaims: [claimOtherPatchWriter, claimNodeClosure, claimNodeEarlierSha, claimNode, claimWrong, claimClosure, claimOtherTargetWriter],
      unsatisfiedDotRequirements: [dotB, dotD, dotE, dotC, dotF, dotA],
      unsatisfiedLamportRequirements: [lampB, lampC, lampD, lampE, lampA],
    });

    expect([...left.witnessedClockCounters.keys()]).toEqual(['alice', 'bob']);
    expect([...left.mintedMaxDots.keys()]).toEqual(['alice', 'bob']);
    expect(left.unresolvedDotClaims[5]?.target).toEqual({ kind: 'owner-closure', sets: ['edge', 'node'] });
    expect(left.equals(right)).toBe(true);

    // Every single field difference yields equals === false.
    expect(left.equals(new ConeBasisWitness({
      witnessedClockCounters: new Map([['alice', 3]]),
      mintedMaxDots: left.mintedMaxDots,
      unresolvedDotClaims: left.unresolvedDotClaims,
      unsatisfiedDotRequirements: left.unsatisfiedDotRequirements,
      unsatisfiedLamportRequirements: left.unsatisfiedLamportRequirements,
    }))).toBe(false);
    expect(left.equals(new ConeBasisWitness({
      witnessedClockCounters: new Map([['alice', 4], ['bob', 2]]),
      mintedMaxDots: left.mintedMaxDots,
      unresolvedDotClaims: left.unresolvedDotClaims,
      unsatisfiedDotRequirements: left.unsatisfiedDotRequirements,
      unsatisfiedLamportRequirements: left.unsatisfiedLamportRequirements,
    }))).toBe(false);
    expect(left.equals(new ConeBasisWitness({
      witnessedClockCounters: left.witnessedClockCounters,
      mintedMaxDots: new Map([['alice', 9], ['bob', 1]]),
      unresolvedDotClaims: left.unresolvedDotClaims,
      unsatisfiedDotRequirements: left.unsatisfiedDotRequirements,
      unsatisfiedLamportRequirements: left.unsatisfiedLamportRequirements,
    }))).toBe(false);
    expect(left.equals(new ConeBasisWitness({
      witnessedClockCounters: left.witnessedClockCounters,
      mintedMaxDots: left.mintedMaxDots,
      unresolvedDotClaims: [claimNode],
      unsatisfiedDotRequirements: left.unsatisfiedDotRequirements,
      unsatisfiedLamportRequirements: left.unsatisfiedLamportRequirements,
    }))).toBe(false);
    expect(left.equals(new ConeBasisWitness({
      witnessedClockCounters: left.witnessedClockCounters,
      mintedMaxDots: left.mintedMaxDots,
      unresolvedDotClaims: left.unresolvedDotClaims,
      unsatisfiedDotRequirements: [dotB],
      unsatisfiedLamportRequirements: left.unsatisfiedLamportRequirements,
    }))).toBe(false);
    expect(left.equals(new ConeBasisWitness({
      witnessedClockCounters: left.witnessedClockCounters,
      mintedMaxDots: left.mintedMaxDots,
      unresolvedDotClaims: left.unresolvedDotClaims,
      unsatisfiedDotRequirements: left.unsatisfiedDotRequirements,
      unsatisfiedLamportRequirements: [lampB],
    }))).toBe(false);

    // compareUnresolvedDotClaims breaks ties on intrinsicFinding and witnessedInSet.
    expect(compareUnresolvedDotClaims(claim(), claim())).toBe(0);
    expect(compareUnresolvedDotClaims(
      claim({ intrinsicFinding: 'absent-in-cut', witnessedInSet: null }),
      claim({ intrinsicFinding: 'wrong-or-set', witnessedInSet: 'edge' }),
    )).toBeLessThan(0);
    expect(compareUnresolvedDotClaims(
      claim({ intrinsicFinding: 'wrong-or-set', witnessedInSet: 'edge' }),
      claim({ intrinsicFinding: 'wrong-or-set', witnessedInSet: 'node' }),
    )).toBeLessThan(0);
  });

  it('rejects every invalid constructor, fromWitnesses, and extend boundary input with E_CONE_RECORD_CORRUPT', async () => {
    const valid = {
      witnessedClockCounters: new Map<string, number>(),
      mintedMaxDots: new Map<string, number>(),
      unresolvedDotClaims: [] as readonly UnresolvedDotClaimFields[],
      unsatisfiedDotRequirements: [] as readonly PersistedDotRequirementFields[],
      unsatisfiedLamportRequirements: [] as readonly PersistedLamportRequirementFields[],
    };
    const invalidInputs: readonly unknown[] = [
      { ...valid, witnessedClockCounters: {} },
      { ...valid, mintedMaxDots: {} },
      { ...valid, witnessedClockCounters: new Map([['', 1]]) },
      { ...valid, witnessedClockCounters: new Map([['alice', 0]]) },
      { ...valid, witnessedClockCounters: new Map([['alice', 1.5]]) },
      { ...valid, unresolvedDotClaims: 'not-array' },
      { ...valid, unsatisfiedDotRequirements: 'not-array' },
      { ...valid, unsatisfiedLamportRequirements: 'not-array' },
      { ...valid, unresolvedDotClaims: [claim({ patchSha: '' })] },
      { ...valid, unresolvedDotClaims: [claim({ counter: 0 })] },
      { ...valid, unresolvedDotClaims: [claim({ target: { kind: 'set', set: 'bad' as 'node' } })] },
      { ...valid, unresolvedDotClaims: [claim({ target: { kind: 'owner-closure', sets: [] } })] },
      { ...valid, unresolvedDotClaims: [claim({ target: { kind: 'owner-closure', sets: ['node', 'node'] } })] },
      { ...valid, unresolvedDotClaims: [claim({ target: { kind: 'invalid' as 'set', set: 'node' } })] },
      { ...valid, unresolvedDotClaims: [claim({ intrinsicFinding: 'bogus' as 'absent-in-cut' })] },
      { ...valid, unresolvedDotClaims: [claim({ intrinsicFinding: 'wrong-or-set', witnessedInSet: null })] },
      { ...valid, unresolvedDotClaims: [claim({ target: { kind: 'set', set: 'node' }, intrinsicFinding: 'wrong-or-set', witnessedInSet: 'node' })] },
      { ...valid, unresolvedDotClaims: [claim({ target: { kind: 'owner-closure', sets: ['edge', 'node'] }, intrinsicFinding: 'wrong-or-set', witnessedInSet: 'node' })] },
      { ...valid, unresolvedDotClaims: [claim({ intrinsicFinding: 'absent-in-cut', witnessedInSet: 'node' })] },
      { ...valid, unresolvedDotClaims: [claim(), claim({ intrinsicFinding: 'wrong-or-set', witnessedInSet: 'edge' })] },
      { ...valid, unsatisfiedDotRequirements: [dotReq({ clockKind: 'bogus' as 'dot' })] },
      { ...valid, unsatisfiedDotRequirements: [dotReq({ required: 0 })] },
      { ...valid, unsatisfiedDotRequirements: [dotReq(), dotReq()] },
      { ...valid, unsatisfiedLamportRequirements: [lamportReq({ writer: '' })] },
      { ...valid, unsatisfiedLamportRequirements: [lamportReq(), lamportReq()] },
    ];
    for (const bad of invalidInputs) {
      expect(() => new ConeBasisWitness(bad as never)).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
    }

    const closedClosure = CausalClosureWitness.fromGenesis([], ConeFrontier.empty());
    const verifiedDots = ExactDotMembershipWitness.fromPersistedClaims([]);
    // @ts-expect-error Exercise invalid projectBasisWitness types.
    expect(() => projectBasisWitness({}, verifiedDots, ConeFrontier.empty())).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
    // @ts-expect-error Exercise invalid projectBasisWitness types.
    expect(() => projectBasisWitness(closedClosure, {}, ConeFrontier.empty())).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
    // @ts-expect-error Exercise invalid projectBasisWitness types.
    expect(() => projectBasisWitness(closedClosure, verifiedDots, {})).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
    expect(() => projectBasisWitness(CausalClosureWitness.unwitnessed(), verifiedDots, ConeFrontier.empty()))
      .toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
    expect(() => projectBasisWitness(closedClosure, ExactDotMembershipWitness.unwitnessed(), ConeFrontier.empty()))
      .toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
    // @ts-expect-error Exercise invalid reconstruct types.
    expect(() => reconstructExactDotMembership({})).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
    // @ts-expect-error Exercise invalid reconstruct types.
    expect(() => reconstructCausalClosure({}, ConeFrontier.empty())).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));

    await expect(extendBasisWitness({} as never, {
      entries: [], frontier: ConeFrontier.empty(), root: ConeRoot.empty(), store: new InMemoryConeRecordStore(),
    })).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
  });
});

describe('ConeBasisWitness projection, incremental extension, and legacy watermarks (#1501)', () => {
  it('projects closed histories to O(writers), retains torn dot/Lamport gaps, and roundtrips via fromPersistedSummary', async () => {
    const aliceEntry = new PatchEntry({
      sha: SHA_A,
      patch: new Patch({
        writer: 'alice', lamport: 2, context: { alice: 2 },
        ops: [
          new NodeAdd('n1', new Dot('alice', 1)),
          new NodeAdd('n2', new Dot('alice', 2)),
          new EdgeAdd({ from: 'n1', to: 'n2', label: 'rel', dot: new Dot('alice', 3) }),
        ],
        observedFrontier: new ObservedWriteFrontier(LANE, []),
      }),
    });
    const bobEntry = new PatchEntry({
      sha: SHA_B,
      patch: new Patch({
        writer: 'bob', lamport: 10, context: { alice: 5, bob: 1 },
        ops: [new NodeAdd('b1', new Dot('bob', 1))],
        observedFrontier: new ObservedWriteFrontier(LANE, [new ObservedWriterHead('alice', SHA_A, 9)]),
      }),
    });
    const frontier = ConeFrontier.empty()
      .advanced('alice', new ConeWriterPosition(SHA_A, 2))
      .advanced('bob', new ConeWriterPosition(SHA_B, 10));

    // Closed history: alice alone -> zero unsatisfied requirements.
    const closedClosure = CausalClosureWitness.fromGenesis([aliceEntry], ConeFrontier.empty().advanced('alice', new ConeWriterPosition(SHA_A, 2)));
    const closedWitness = projectBasisWitness(closedClosure, ExactDotMembershipWitness.fromPersistedClaims([]), ConeFrontier.empty().advanced('alice', new ConeWriterPosition(SHA_A, 2)));
    expect(closedWitness.unsatisfiedDotRequirements).toEqual([]);
    expect(closedWitness.unsatisfiedLamportRequirements).toEqual([]);
    expect([...closedWitness.witnessedClockCounters.entries()]).toEqual([['alice', 3]]);
    expect([...closedWitness.mintedMaxDots.entries()]).toEqual([['alice', 3]]);

    // Torn history: bob requires alice dot 5 and Lamport 9 -> both retained and reconstructed identically.
    const tornClosure = CausalClosureWitness.fromGenesis([aliceEntry, bobEntry], frontier);
    const tornWitness = projectBasisWitness(tornClosure, ExactDotMembershipWitness.fromPersistedClaims([]), frontier);
    expect(tornWitness.unsatisfiedDotRequirements).toEqual([
      { writer: 'alice', required: 5, clockKind: 'dot', patchSha: SHA_B, patchWriter: 'bob' },
    ]);
    expect(tornWitness.unsatisfiedLamportRequirements).toEqual([
      { writer: 'alice', required: 9, patchSha: SHA_B, patchWriter: 'bob' },
    ]);
    const reconstructed = reconstructCausalClosure(tornWitness, frontier);
    expect(reconstructed.status).toBe('torn-causal-gap');
    expect(reconstructed.gaps).toEqual(tornClosure.gaps);
  });

  it('extends incrementally with 0 store/feed reads on clean modern deltas, resolves legacy watermarks, and handles dot/feed obstructions', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);

    // Base has property-only alice patch at Lamport 5 (context {}, witnessedClockCounters empty) + carol ReferenceAttach + EdgeAdd.
    const a1 = pushPatch(feed, new Patch({ writer: 'alice', lamport: 5, context: {}, ops: [new NodePropSet('n1', 'k', 'v')] }));
    const c1 = pushPatch(feed, new Patch({
      writer: 'carol', lamport: 1, context: {},
      ops: [
        new NodeAdd('n1', new Dot('carol', 1)),
        new NodeAdd('n2', new Dot('carol', 2)),
        new EdgeAdd({ from: 'n1', to: 'n2', label: 'rel', dot: new Dot('carol', 3) }),
        new ReferenceAttach({
          graph: new GraphIdentity(LANE),
          owner: EdgeRecord.fromLegacyEdge({ from: 'n1', to: 'n2', label: 'rel' }),
          slot: new AttachmentKey('edge-slot'),
          reference: owned('team/edge-ref'),
          observed: ['carol:3'],
          dots: [new Dot('carol', 4), new Dot('carol', 5), new Dot('carol', 6)],
        }),
      ],
    }));
    const ingest = new ConeIngest({ store, feed, scope: new LaneConeScope(LANE), admission: OPEN_ADMISSION });
    await ingest.advance();
    const baseStored = await store.readBasis(ConeBasisHead.forLane(LANE));
    if (baseStored === null || baseStored.basis.witness === null) { throw new Error('expected base witness'); }

    // 1. Clean modern delta with no dot observations -> 0 readRecords, 0 patchAt.
    const d1 = pushPatch(feed, new Patch({
      writer: 'dave', lamport: 2, context: { carol: 6, dave: 1 },
      ops: [new NodeAdd('d1', new Dot('dave', 1))],
      observedFrontier: new ObservedWriteFrontier(LANE, [new ObservedWriterHead('carol', c1.sha, 1)]),
    }));
    const d2 = pushPatch(feed, new Patch({
      writer: 'dave', lamport: 3, context: { dave: 1 },
      ops: [
        new EdgeAdd({ from: 'd1', to: 'n1', label: 'e', dot: new Dot('dave', 2) }),
        new ReferenceAttach({
          graph: new GraphIdentity(LANE),
          owner: NodeRecord.fromLegacyNodeId('d1'),
          slot: new AttachmentKey('ref'),
          reference: owned('team/d-ref'),
          observed: [],
          dots: [new Dot('dave', 3)],
        }),
        new NodePropSet('d1', 'p', 'v'),
      ],
      observedFrontier: new ObservedWriteFrontier(LANE, []),
    }));
    const readSpy = vi.spyOn(store, 'readRecords');
    const patchAtSpy = vi.spyOn(feed, 'patchAt');
    const modernFrontier = baseStored.basis.frontier.advanced('dave', new ConeWriterPosition(d2.sha, 3));
    const modernExt = await extendBasisWitness(baseStored.basis.witness, {
      entries: [d1, d2], frontier: modernFrontier, root: baseStored.basis.root, store,
      baseFrontier: baseStored.basis.frontier,
      legacyClockContext: { lane: LANE, store, meteredFeed: feed },
    });
    expect(modernExt).not.toBeInstanceOf(ConeObstruction);
    expect(readSpy).not.toHaveBeenCalled();
    expect(patchAtSpy).not.toHaveBeenCalled();
    if (modernExt instanceof ConeObstruction) { throw new Error('expected extension'); }
    expect(modernExt.causalClosure.isClosed).toBe(true);
    expect(modernExt.witness.witnessedClockCounters.get('dave')).toBe(3);

    // 2. Legacy delta referencing already-covered carol:4 or absent writer 'ghost':1 -> 0 patchAt calls.
    const coveredLegacy = new PatchEntry({
      sha: SHA_C,
      patch: new Patch({ writer: 'eve', lamport: 6, context: { carol: 4, ghost: 1, eve: 1 }, ops: [new NodePropSet('n1', 'e', '1')] }),
    });
    const coveredExt = await extendBasisWitness(baseStored.basis.witness, {
      entries: [coveredLegacy], frontier: baseStored.basis.frontier.advanced('eve', new ConeWriterPosition(SHA_C, 6)),
      root: baseStored.basis.root, store, baseFrontier: baseStored.basis.frontier,
      legacyClockContext: { lane: LANE, store, meteredFeed: feed },
    });
    expect(coveredExt).not.toBeInstanceOf(ConeObstruction);
    expect(patchAtSpy).not.toHaveBeenCalled();

    // 3. Legacy delta referencing uncovered base writer alice's Lamport 5 -> resolves via inspectReferencedBaseClocks!
    const legacyEntry = pushPatch(feed, new Patch({
      writer: 'bob', lamport: 6, context: { alice: 5, bob: 1 },
      ops: [new NodeAdd('b1', new Dot('bob', 1))],
    }));
    const legacyFrontier = baseStored.basis.frontier.advanced('bob', new ConeWriterPosition(legacyEntry.sha, 6));
    const legacyExt = await extendBasisWitness(baseStored.basis.witness, {
      entries: [legacyEntry], frontier: legacyFrontier, root: baseStored.basis.root, store,
      baseFrontier: baseStored.basis.frontier,
      legacyClockContext: { lane: LANE, store, meteredFeed: feed },
    });
    expect(legacyExt).not.toBeInstanceOf(ConeObstruction);
    if (legacyExt instanceof ConeObstruction) { throw new Error('expected legacyExt'); }
    expect(legacyExt.causalClosure.isClosed).toBe(true);
    expect(legacyExt.witness.unsatisfiedDotRequirements).toEqual([]);
    expect(patchAtSpy).toHaveBeenCalledTimes(1);

    // 4. Legacy base inspection obstruction propagates cleanly.
    const unavailEvt = new EventId(5, 'alice', a1.sha, 0);
    patchAtSpy.mockResolvedValueOnce(new ConeRecoveryObstruction(unavailEvt, 'unavailable'));
    const obstructedLegacy = await extendBasisWitness(baseStored.basis.witness, {
      entries: [legacyEntry], frontier: legacyFrontier, root: baseStored.basis.root, store,
      baseFrontier: baseStored.basis.frontier,
      legacyClockContext: { lane: LANE, store, meteredFeed: feed },
    });
    expect(obstructedLegacy).toBeInstanceOf(HistoricalPatchUnavailableObstruction);

    // 5. Missing ConeDotPage returns ConeDotPageUnavailableObstruction; non-dot-page ConeRecordError rethrows.
    const removeEntry = new PatchEntry({
      sha: SHA_B,
      patch: new Patch({ writer: 'bob', lamport: 7, context: { carol: 1 }, ops: [new NodeRemove('n1', ['carol:1'])] }),
    });
    readSpy.mockRejectedValueOnce(new PersistenceError('missing dot page', PersistenceError.E_MISSING_OBJECT));
    const dotObs = await extendBasisWitness(baseStored.basis.witness, {
      entries: [removeEntry], frontier: baseStored.basis.frontier, root: baseStored.basis.root, store,
    });
    expect(dotObs).toBeInstanceOf(ConeDotPageUnavailableObstruction);

    readSpy.mockRejectedValueOnce(new ConeRecordError('corrupt dot', { code: 'E_CONE_RECORD_CORRUPT' }));
    await expect(extendBasisWitness(baseStored.basis.witness, {
      entries: [removeEntry], frontier: baseStored.basis.frontier, root: baseStored.basis.root, store,
    })).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });

    // 6. Delta containing BOTH a legacy watermark for alice:7 AND two alice patches (L7, L8) -> 0 base feed reads & covers multi-entry delta lamport merge!
    patchAtSpy.mockClear();
    const a2 = new PatchEntry({
      sha: '9'.repeat(40),
      patch: new Patch({ writer: 'alice', lamport: 7, context: {}, ops: [new NodePropSet('n1', 'k', 'v2')] }),
    });
    const a3 = new PatchEntry({
      sha: '6'.repeat(40),
      patch: new Patch({ writer: 'alice', lamport: 8, context: {}, ops: [new NodePropSet('n1', 'k', 'v2b')] }),
    });
    const b2 = new PatchEntry({
      sha: '8'.repeat(40),
      patch: new Patch({ writer: 'bob', lamport: 9, context: { alice: 7 }, ops: [new NodePropSet('n1', 'k', 'v3')] }),
    });
    const deltaCovered = await extendBasisWitness(baseStored.basis.witness, {
      entries: [a2, a3, b2],
      frontier: baseStored.basis.frontier.advanced('alice', new ConeWriterPosition(a3.sha, 8)).advanced('bob', new ConeWriterPosition(b2.sha, 9)),
      root: baseStored.basis.root, store, baseFrontier: baseStored.basis.frontier,
      legacyClockContext: { lane: LANE, store, meteredFeed: feed },
    });
    expect(deltaCovered).not.toBeInstanceOf(ConeObstruction);
    if (deltaCovered instanceof ConeObstruction) { throw new Error('expected deltaCovered'); }
    expect(deltaCovered.causalClosure.isClosed).toBe(true);
    expect(patchAtSpy).not.toHaveBeenCalled();

    // 7. Delta with foreign minted dot on opMintedSelfClock returns 0 for non-matching writer.
    const foreignOpEntry = new PatchEntry({
      sha: '7'.repeat(40),
      patch: new Patch({
        writer: 'frank', lamport: 1, context: {},
        ops: [
          new NodeAdd('f1', new Dot('other', 9)),
          new ReferenceAttach({
            graph: new GraphIdentity(LANE),
            owner: NodeRecord.fromLegacyNodeId('f1'),
            slot: new AttachmentKey('s'),
            reference: owned('team/x'),
            observed: [],
            dots: [new Dot('other', 10)],
          }),
        ],
      }),
    });
    const foreignExt = await extendBasisWitness(baseStored.basis.witness, {
      entries: [foreignOpEntry],
      frontier: baseStored.basis.frontier.advanced('frank', new ConeWriterPosition(foreignOpEntry.sha, 1)),
      root: baseStored.basis.root, store, baseFrontier: baseStored.basis.frontier,
      legacyClockContext: { lane: LANE, store, meteredFeed: feed },
    });
    expect(foreignExt).not.toBeInstanceOf(ConeObstruction);

    // 8. Extending without optional baseFrontier or without legacyClockContext skips base feed reads cleanly.
    const noBaseFrontierExt = await extendBasisWitness(baseStored.basis.witness, {
      entries: [], frontier: baseStored.basis.frontier, root: baseStored.basis.root, store,
    });
    expect(noBaseFrontierExt).not.toBeInstanceOf(ConeObstruction);
    const noLegacyCtxExt = await extendBasisWitness(baseStored.basis.witness, {
      entries: [coveredLegacy], frontier: baseStored.basis.frontier.advanced('eve', new ConeWriterPosition(SHA_C, 6)),
      root: baseStored.basis.root, store, baseFrontier: baseStored.basis.frontier,
    });
    expect(noLegacyCtxExt).not.toBeInstanceOf(ConeObstruction);
  });

  it('catches interior buried refuted dots and interior torn causal gaps across cold-start, captured, and incremental reads (#1501 AC-1 & AC-3)', async () => {
    // 1. Interior buried refuted dot: alice:2, Bob B1 removes nonexistent alice:1, Bob B2 appends benign bob:2.
    const refStore = new InMemoryConeRecordStore();
    const refFeed = new MemoryConeFeed(LANE);
    const a1 = pushPatch(refFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 2 }, ops: [new NodeAdd('n1', new Dot('alice', 2))] }));
    pushPatch(refFeed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 2, bob: 1 }, ops: [new NodeRemove('n1', ['alice:1'])] }));
    const b2 = pushPatch(refFeed, new Patch({ writer: 'bob', lamport: 3, context: { bob: 2 }, ops: [new NodeAdd('n2', new Dot('bob', 2))] }));
    await new ConeIngest({ store: refStore, feed: refFeed, scope: new LaneConeScope(LANE) }).advance();
    const refHead = await refStore.readBasis(ConeBasisHead.forLane(LANE));
    if (refHead === null) { throw new Error('expected refHead'); }

    const tipsH = new Map([['alice', a1.sha], ['bob', b2.sha]]);
    // Matches [0..H] FrontierDerivationService.verifyWitnessedFrontier!
    const oracle = await new FrontierDerivationService({ lane: LANE, store: new InMemoryConeRecordStore(), feed: refFeed })
      .verifyWitnessedFrontier({ frontier: tipsH });
    expect(oracle).toBeInstanceOf(WitnessedFrontierDerivation);
    if (!(oracle instanceof WitnessedFrontierDerivation)) { throw new Error('expected oracle'); }
    expect(DotMembershipAssessment.evaluate({
      frontier: oracle.derivation.frontier, causalClosure: oracle.causalClosure, dotMembership: oracle.dotMembership, liveTips: tipsH,
    }).status).toBe('positively-refuted');

    // Cold-start CurrentObservationAcquirer and CapturedWorldlineAcquirer both refuse E_DERIVATION_DOT_REFUTED.
    await expect(new CurrentObservationAcquirer({ store: refStore, feed: refFeed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });
    const refCap = await CapturedConeBasis.of(nodeCrypto, LANE, { seedRevision: refHead.revision, tips: tipsH });
    await expect(new CapturedWorldlineAcquirer({ lane: LANE, store: refStore, feed: refFeed }).acquire(refCap))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });

    // Incremental delta: Carol appends C1 on top of H -> still refuses E_DERIVATION_DOT_REFUTED!
    pushPatch(refFeed, new Patch({ writer: 'carol', lamport: 4, context: { carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))] }));
    await expect(new CurrentObservationAcquirer({ store: refStore, feed: refFeed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });

    // 2. Interior buried torn causal gap: Bob B1 requires alice:5, Bob B2 appends benign bob:2.
    const gapStore = new InMemoryConeRecordStore();
    const gapFeed = new MemoryConeFeed(LANE);
    const ga1 = pushPatch(gapFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    pushPatch(gapFeed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 5, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const gb2 = pushPatch(gapFeed, new Patch({ writer: 'bob', lamport: 3, context: { bob: 2 }, ops: [new NodeAdd('b2', new Dot('bob', 2))] }));
    await new ConeIngest({ store: gapStore, feed: gapFeed, scope: new LaneConeScope(LANE) }).advance();
    const gapHead = await gapStore.readBasis(ConeBasisHead.forLane(LANE));
    if (gapHead === null) { throw new Error('expected gapHead'); }
    await expect(new CurrentObservationAcquirer({ store: gapStore, feed: gapFeed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });
    const gapCap = await CapturedConeBasis.of(nodeCrypto, LANE, {
      seedRevision: gapHead.revision, tips: new Map([['alice', ga1.sha], ['bob', gb2.sha]]),
    });
    await expect(new CapturedWorldlineAcquirer({ lane: LANE, store: gapStore, feed: gapFeed }).acquire(gapCap))
      .rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });
    pushPatch(gapFeed, new Patch({ writer: 'carol', lamport: 4, context: { carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))] }));
    await expect(new CurrentObservationAcquirer({ store: gapStore, feed: gapFeed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });

    // 3. F1 floating tombstone: partial cut lacking alice:1 classifies missing-evidence; once alice:1 arrives, resolves to [].
    const f1Store = new InMemoryConeRecordStore();
    const f1Feed = new MemoryConeFeed(LANE);
    pushPatch(f1Feed, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeRemove('n1', ['alice:1'])] }));
    await new ConeIngest({ store: f1Store, feed: f1Feed, scope: new LaneConeScope(LANE) }).advance();
    const partial = await f1Store.readBasis(ConeBasisHead.forLane(LANE));
    if (partial === null || partial.basis.witness === null) { throw new Error('expected partial'); }
    expect(DotMembershipAssessment.evaluate({
      frontier: partial.basis.frontier,
      causalClosure: reconstructCausalClosure(partial.basis.witness, partial.basis.frontier),
      dotMembership: reconstructExactDotMembership(partial.basis.witness),
      liveTips: await f1Feed.writerTips(LANE),
    }).status).toBe('missing-evidence');

    pushPatch(f1Feed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await new ConeIngest({ store: f1Store, feed: f1Feed, scope: new LaneConeScope(LANE) }).advance();
    const healed = await f1Store.readBasis(ConeBasisHead.forLane(LANE));
    expect(healed?.basis.witness?.unresolvedDotClaims).toEqual([]);

    // 4. F-4: buried cross-OR-Set remover (Alice NodeAdd alice:1, Bob B1 EdgeRemove alice:1, Bob B2 benign bob:2) -> E_DERIVATION_DOT_REFUTED.
    const crossStore = new InMemoryConeRecordStore();
    const crossFeed = new MemoryConeFeed(LANE);
    pushPatch(crossFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    pushPatch(crossFeed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 }, ops: [new EdgeRemove({ from: 'n1', to: 'n2', label: 'rel', observedDots: ['alice:1'] })] }));
    pushPatch(crossFeed, new Patch({ writer: 'bob', lamport: 3, context: { bob: 2 }, ops: [new NodeAdd('n2', new Dot('bob', 2))] }));
    await new ConeIngest({ store: crossStore, feed: crossFeed, scope: new LaneConeScope(LANE) }).advance();
    await expect(new CurrentObservationAcquirer({ store: crossStore, feed: crossFeed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });
    pushPatch(crossFeed, new Patch({ writer: 'carol', lamport: 4, context: { carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))] }));
    await expect(new CurrentObservationAcquirer({ store: crossStore, feed: crossFeed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });
  });

  it('resolves legacy watermarks on warm-cache #cachedSeed extensions (F-2/BM-F-2) and deduplicates owner-closure claims (BM-F-4)', async () => {
    // 1. F-2 / BM-F-2: property-only Alice(L5, L6) persisted in base -> Read 1 populates #cachedSeed -> Read 2 legacy Bob(alice:5) succeeds!
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = pushPatch(feed, new Patch({ writer: 'alice', lamport: 5, context: {}, ops: [new NodePropSet('n1', 'k', 'v1')] }));
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 6, context: {}, ops: [new NodePropSet('n1', 'k', 'v2')] }));
    await new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) }).advance();

    const acquirer = new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) });
    const read1 = await acquirer.acquire();
    expect(read1).not.toBeInstanceOf(ConeObstruction);

    // Modern delta on warm #cachedSeed still does ZERO patchAt calls.
    const patchAtSpy = vi.spyOn(feed, 'patchAt');
    pushPatch(feed, new Patch({
      writer: 'carol', lamport: 7, context: { carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))],
      observedFrontier: new ObservedWriteFrontier(LANE, []),
    }));
    const readModern = await acquirer.acquire();
    expect(readModern).not.toBeInstanceOf(ConeObstruction);
    expect(patchAtSpy).not.toHaveBeenCalled();

    // Legacy delta referencing earlier base Lamport alice:5 succeeds via on-demand legacy inspection (and respects maxBaseHistoryWalkEntries).
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 8, context: { alice: 5, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    await expect(acquirer.acquire({ maxBaseHistoryWalkEntries: 1 })).rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    const readLegacy = await acquirer.acquire();
    expect(readLegacy).not.toBeInstanceOf(ConeObstruction);
    if (readLegacy instanceof ConeObstruction) { throw new Error('expected readLegacy'); }
    expect(readLegacy.witness?.causalClosure.isClosed).toBe(true);

    // Subsequent legacy delta referencing alice:5 again merges alice's cached witnessedLamports with delta lamports -> 0 patchAt!
    patchAtSpy.mockClear();
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 9, context: {}, ops: [new NodePropSet('n1', 'k', 'v3')] }));
    pushPatch(feed, new Patch({ writer: 'dave', lamport: 10, context: { alice: 5, dave: 1 }, ops: [new NodeAdd('d1', new Dot('dave', 1))] }));
    const readLegacy2 = await acquirer.acquire();
    expect(readLegacy2).not.toBeInstanceOf(ConeObstruction);
    expect(patchAtSpy).not.toHaveBeenCalled();

    // Unavailable legacy base patch during warm-cache extendCoverage propagates HistoricalPatchUnavailableObstruction.
    const unavailAcq = new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) });
    const storeU = new InMemoryConeRecordStore();
    const feedU = new MemoryConeFeed(LANE);
    const ua1 = pushPatch(feedU, new Patch({ writer: 'alice', lamport: 5, context: {}, ops: [new NodePropSet('n1', 'k', 'v')] }));
    await new ConeIngest({ store: storeU, feed: feedU, scope: new LaneConeScope(LANE) }).advance();
    const acqU = new CurrentObservationAcquirer({ store: storeU, feed: feedU, scope: new LaneConeScope(LANE) });
    expect(await acqU.acquire()).not.toBeInstanceOf(ConeObstruction);
    pushPatch(feedU, new Patch({ writer: 'bob', lamport: 6, context: { alice: 5, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    vi.spyOn(feedU, 'patchAt').mockResolvedValueOnce(new ConeRecoveryObstruction(new EventId(5, 'alice', ua1.sha, 0), 'unavailable'));
    expect(await acqU.acquire()).toBeInstanceOf(HistoricalPatchUnavailableObstruction);
    expect(unavailAcq).toBeDefined();
    expect(a1.sha).toBeDefined();

    // 2. BM-F-4: owner-closure unresolved claim survives persist -> reconstruct -> extend without duplication.
    const ocStore = new InMemoryConeRecordStore();
    const ocFeed = new MemoryConeFeed(LANE);
    const ocEntry = pushPatch(ocFeed, new Patch({
      writer: 'bob', lamport: 1, context: { bob: 3 },
      ops: [new ReferenceAttach({
        graph: new GraphIdentity(LANE),
        owner: EdgeRecord.fromLegacyEdge({ from: 'n1', to: 'n2', label: 'rel' }),
        slot: new AttachmentKey('edge-slot'),
        reference: owned('team/child'),
        observed: ['alice:1'],
        dots: [new Dot('bob', 1), new Dot('bob', 2), new Dot('bob', 3)],
      })],
    }));
    await new ConeIngest({ store: ocStore, feed: ocFeed, scope: new LaneConeScope(LANE), admission: OPEN_ADMISSION }).advance();
    const ocStored = await ocStore.readBasis(ConeBasisHead.forLane(LANE));
    if (ocStored === null || ocStored.basis.witness === null) { throw new Error('expected ocStored witness'); }
    expect(ocStored.basis.witness.unresolvedDotClaims).toHaveLength(1);
    expect(ocStored.basis.witness.unresolvedDotClaims[0]?.target).toEqual({ kind: 'owner-closure', sets: ['edge', 'node'] });
    const reExtended = await reconstructExactDotMembership(ocStored.basis.witness).extended([ocEntry], ocStore, ocStored.basis.root);
    expect(reExtended.unresolvedClaims).toHaveLength(1);
  });
});
