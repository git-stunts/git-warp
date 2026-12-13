import { execFileSync } from 'node:child_process';
import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import type PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import ConeObstructedError from '../../../src/domain/errors/ConeObstructedError.ts';
import ConeStoreUnavailableError from '../../../src/domain/errors/ConeStoreUnavailableError.ts';
import PersistenceError from '../../../src/domain/errors/PersistenceError.ts';
import { applyFast, WarpState } from '../../../src/domain/services/JoinReducer.ts';
import ConeIngest from '../../../src/domain/services/cone/ConeIngest.ts';
import ConeObstruction from '../../../src/domain/services/cone/ConeObstruction.ts';
import ConeRecordKey from '../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeSharedDotObstruction from '../../../src/domain/services/cone/ConeSharedDotObstruction.ts';
import LaneConeScope from '../../../src/domain/services/cone/LaneConeScope.ts';
import {
  E_DERIVATION_CAUSAL_GAP,
  E_DERIVATION_DOT_MISSING_EVIDENCE,
  E_DERIVATION_DOT_REFUTED,
  Support,
} from '../../../src/domain/services/cone/recovery/DerivationSupportAssessment.ts';
import ExactDotMembershipWitness from '../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import { createStateReader } from '../../../src/domain/services/state/StateReader.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../src/domain/types/ops/NodeRemove.ts';
import {
  appendPatch,
  createSpikeRepo,
  disposeSpikeRepos,
  observedFrom,
  type SpikeRepository,
} from '../../helpers/FrontierRelativeRecoveryFixture.ts';

const CASE_TIMEOUT_MS = 120_000;

function reduceFastEntries(entries: readonly PatchEntry[]): WarpState {
  const state = WarpState.empty();
  for (const entry of entries) {
    applyFast(state, entry.patch, entry.sha);
  }
  return state;
}

async function readNodeDotClaim(
  repo: SpikeRepository,
  root: Parameters<SpikeRepository['reader']['records']>[0],
  writerId: string,
  counter: number,
) {
  const key = ConeRecordKey.forDotPage('node', writerId, 0);
  const snapshot = await repo.reader.records(root, [key]);
  return snapshot.dotPage('node', writerId, 0).claim(counter);
}

/** Transfers all Git objects reachable from `rootOid` except `omittedBlobOid` into `targetDir`. */
function copyRootWithoutBlob(sourceDir: string, targetDir: string, rootOid: string, omittedBlobOid: string): void {
  const listed = execFileSync('git', ['rev-list', '--objects', rootOid], { cwd: sourceDir, encoding: 'utf8' });
  const filtered = listed
    .split('\n')
    .filter((line) => line.length > 0 && !line.startsWith(omittedBlobOid))
    .join('\n') + '\n';
  const pack = execFileSync('git', ['pack-objects', '--stdout', '--quiet'], { cwd: sourceDir, input: filtered });
  execFileSync('git', ['unpack-objects', '-q'], { cwd: targetDir, input: pack });
}

describe('Spike #1435 Experiment 15: R1/R2 sparse causal evidence, exact dot membership, and cost bounds', () => {
  afterEach(disposeSpikeRepos);

  it('Exp 15a: referenced dot never minted — ConeFold unchanged, R1/R2 positively refutes against live tips and marks missing-evidence offline', async () => {
    const repo = await createSpikeRepo();
    const a1 = await appendPatch(repo, new Patch({
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('task:a1', new Dot('alice', 1))],
    }));
    const a2 = await appendPatch(repo, new Patch({
      writer: 'alice',
      lamport: 2,
      context: { alice: 3 },
      ops: [new NodeAdd('task:a3', new Dot('alice', 3))],
      observedFrontier: observedFrom(repo.lane, [a1]),
    }));

    const z1Ctx2 = await appendPatch(repo, new Patch({
      writer: 'zane',
      lamport: 3,
      context: { alice: 2 },
      ops: [new NodeRemove('task:target', ['alice:2'])],
      observedFrontier: observedFrom(repo.lane, [a2]),
    }));
    const tipsCtx2 = new Map([['alice', a2.sha], ['zane', z1Ctx2.sha]]);
    const hCtx2 = await repo.recovery.verifyFrontier({ frontier: tipsCtx2 });
    const supportCtx2 = Support.for(hCtx2, tipsCtx2);
    const supportCtx2Offline = Support.for(hCtx2, null);
    const claimCtx2 = await readNodeDotClaim(repo, hCtx2.root, 'alice', 2);

    const z1Ctx3 = await appendPatch(repo, new Patch({
      writer: 'zane3',
      lamport: 3,
      context: { alice: 3 },
      ops: [new NodeRemove('task:target', ['alice:2'])],
      observedFrontier: observedFrom(repo.lane, [a2]),
    }));
    const tipsCtx3 = new Map([['alice', a2.sha], ['zane3', z1Ctx3.sha]]);
    const hCtx3 = await repo.recovery.verifyFrontier({ frontier: tipsCtx3 });
    const supportCtx3 = Support.for(hCtx3, tipsCtx3);

    console.log('SPIKE_1435_EXP15A_R1R2', JSON.stringify({
      ctx2Live: {
        causalClosure: supportCtx2.causalClosure,
        dotMembership: supportCtx2.dotMembership,
        discrepancies: supportCtx2.dotDiscrepancies,
        obstructionCode: supportCtx2.obstructionCode,
        supportsCurrentRead: supportCtx2.supportsCurrentRead,
        supportsHistoricalRead: supportCtx2.supportsHistoricalReadAt(hCtx2.frontier),
        pagesRead: hCtx2.dotMembership.pagesRead,
      },
      ctx2Offline: {
        dotMembership: supportCtx2Offline.dotMembership,
        obstructionCode: supportCtx2Offline.obstructionCode,
      },
      ctx3Live: {
        dotMembership: supportCtx3.dotMembership,
        obstructionCode: supportCtx3.obstructionCode,
        supportsCurrentRead: supportCtx3.supportsCurrentRead,
      },
    }));

    // Existing ConeFold semantics preserved (unowned remover claim still recorded in ConeDotPage).
    expect([...claimCtx2.owners]).toEqual([]);
    expect([...claimCtx2.removers]).toEqual(['task:target']);

    // R1/R2: vector-clock closure is 'closed', but ExactDotMembershipWitness + Support.for positively refute alice:2.
    for (const [h, s] of [[hCtx2, supportCtx2], [hCtx3, supportCtx3]] as const) {
      expect(s.causalClosure).toBe('closed');
      expect(s.dotMembership).toBe('positively-refuted');
      expect(s.dotDiscrepancies).toHaveLength(1);
      expect(s.dotDiscrepancies[0]).toMatchObject({
        writer: 'alice',
        counter: 2,
        classification: 'refuted-never-minted',
        witnessedInSet: null,
      });
      expect(s.obstructionCode).toBe(E_DERIVATION_DOT_REFUTED);
      expect(s.supportsCurrentRead).toBe(false);
      expect(s.supportsHistoricalReadAt(h.frontier)).toBe(false);
      expect(s.blocksAbsenceProof).toBe(true);
      expect(s.blocksEntityScan).toBe(true);
    }

    // Without live writer tips (offline pinned check), cannot positively refute never-minted -> 'missing-evidence'.
    expect(supportCtx2Offline.dotMembership).toBe('missing-evidence');
    expect(supportCtx2Offline.dotDiscrepancies[0]?.classification).toBe('missing-evidence');
    expect(supportCtx2Offline.obstructionCode).toBe(E_DERIVATION_DOT_MISSING_EVIDENCE);
    expect(supportCtx2Offline.supportsHistoricalReadAt(hCtx2.frontier)).toBe(false);
  }, CASE_TIMEOUT_MS);

  it('Exp 15b: referenced dot minted outside captured frontier (non-monotone pre-#1013 chain) refused and healed on extension', async () => {
    const repo = await createSpikeRepo();
    const a1 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('task:a1', new Dot('alice', 1))],
    }));
    const a2 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 3 }, ops: [new NodeAdd('task:a3', new Dot('alice', 3))],
      observedFrontier: observedFrom(repo.lane, [a1]),
    }));
    const a3 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 3, context: { alice: 3 }, ops: [new NodeAdd('task:a2', new Dot('alice', 2))],
      observedFrontier: observedFrom(repo.lane, [a2]),
    }));

    // 15b-i: legacy/uncausal zane without observedFrontier referencing alice:2 minted in omitted A_3.
    const zLegacy = await appendPatch(repo, new Patch({
      writer: 'zane', lamport: 4, context: { alice: 2 }, ops: [new NodeRemove('task:a2', ['alice:2'])],
    }));
    const fTornLegacy = new Map([['alice', a2.sha], ['zane', zLegacy.sha]]);
    const fRealLiveLegacy = new Map([['alice', a3.sha], ['zane', zLegacy.sha]]);
    const hTornLegacy = await repo.recovery.verifyFrontier({ frontier: fTornLegacy });

    // Against real liveTips (alice -> a3.sha !== a2.sha): classified as 'missing-evidence' (not positively refuted!).
    const supportRealLive = Support.for(hTornLegacy, fRealLiveLegacy);
    // Against synthetic self-consistent torn tips (fTornLegacy): still refused fail-closed!
    const supportSyntheticTorn = Support.for(hTornLegacy, fTornLegacy);

    // Extending to complete frontier heals the dot discrepancy and tombstones task:a2.
    const hCompleteLegacy = await repo.recovery.extendCoverage(hTornLegacy, fRealLiveLegacy);
    const supportHealed = Support.for(hCompleteLegacy, fRealLiveLegacy);
    const a2NodeAfterExtend = await repo.reader.node(hCompleteLegacy.root, 'task:a2');

    // 15b-ii: zane with observedFrontier: [A_3] at torn cut F_torn = { alice: A_2, zaneobs: Z_obs }.
    const zObserved = await appendPatch(repo, new Patch({
      writer: 'zaneobs',
      lamport: 4,
      context: { alice: 2 },
      ops: [new NodeRemove('task:a2', ['alice:2'])],
      observedFrontier: observedFrom(repo.lane, [a3]),
    }));
    const fTornObserved = new Map([['alice', a2.sha], ['zaneobs', zObserved.sha]]);
    const fRealLiveObserved = new Map([['alice', a3.sha], ['zaneobs', zObserved.sha]]);
    const hTornObserved = await repo.recovery.verifyFrontier({ frontier: fTornObserved });
    const supportTornObserved = Support.for(hTornObserved, fRealLiveObserved);

    console.log('SPIKE_1435_EXP15B_R1R2', JSON.stringify({
      realLiveTorn: {
        dotMembership: supportRealLive.dotMembership,
        obstructionCode: supportRealLive.obstructionCode,
        supportsCurrentRead: supportRealLive.supportsCurrentRead,
        supportsHistoricalRead: supportRealLive.supportsHistoricalReadAt(hTornLegacy.frontier),
      },
      syntheticTorn: {
        dotMembership: supportSyntheticTorn.dotMembership,
        obstructionCode: supportSyntheticTorn.obstructionCode,
        supportsCurrentRead: supportSyntheticTorn.supportsCurrentRead,
      },
      healed: {
        dotMembership: supportHealed.dotMembership,
        obstructionCode: supportHealed.obstructionCode,
        supportsCurrentRead: supportHealed.supportsCurrentRead,
        taskA2Alive: a2NodeAfterExtend.isAlive(),
      },
      observedTorn: {
        causalClosure: supportTornObserved.causalClosure,
        dotMembership: supportTornObserved.dotMembership,
        obstructionCode: supportTornObserved.obstructionCode,
      },
    }));

    expect(supportRealLive.causalClosure).toBe('closed');
    expect(supportRealLive.dotMembership).toBe('missing-evidence');
    expect(supportRealLive.dotDiscrepancies[0]).toMatchObject({ writer: 'alice', counter: 2, classification: 'missing-evidence' });
    expect(supportRealLive.obstructionCode).toBe(E_DERIVATION_DOT_MISSING_EVIDENCE);
    expect(supportRealLive.supportsCurrentRead).toBe(false);
    expect(supportRealLive.supportsHistoricalReadAt(hTornLegacy.frontier)).toBe(false);

    expect(supportSyntheticTorn.dotMembership).toBe('positively-refuted');
    expect(supportSyntheticTorn.obstructionCode).toBe(E_DERIVATION_DOT_REFUTED);
    expect(supportSyntheticTorn.supportsCurrentRead).toBe(false);
    expect(supportSyntheticTorn.supportsHistoricalReadAt(hTornLegacy.frontier)).toBe(false);

    expect(supportHealed.dotMembership).toBe('verified');
    expect(supportHealed.dotDiscrepancies).toEqual([]);
    expect(supportHealed.obstructionCode).toBeNull();
    expect(supportHealed.supportsCurrentRead).toBe(true);
    expect(supportHealed.supportsHistoricalReadAt(hCompleteLegacy.frontier)).toBe(true);
    expect(a2NodeAfterExtend.isAlive()).toBe(false);

    // 15b-ii: BOTH lamport causal gap AND exact dot missing-evidence detected; causal gap precedes dot code.
    expect(supportTornObserved.causalClosure).toBe('torn-causal-gap');
    expect(supportTornObserved.dotMembership).toBe('missing-evidence');
    expect(supportTornObserved.obstructionCode).toBe(E_DERIVATION_CAUSAL_GAP);
    expect(supportTornObserved.supportsCurrentRead).toBe(false);
    expect(supportTornObserved.supportsHistoricalReadAt(hTornObserved.frontier)).toBe(false);
  }, CASE_TIMEOUT_MS);

  it('Exp 15c: same-set contract preserved (#1124 F1 vs ConeSharedDotObstruction) and cross-OR-Set positively refuted', async () => {
    // 15c-i: Same OR-Set ('node') — JoinReducer (#1124 F1) vs ConeDotLedger (ConeSharedDotObstruction) unchanged.
    const sameSetRepo = await createSpikeRepo();
    const s1 = await appendPatch(sameSetRepo, new Patch({
      writer: 'alice',
      lamport: 1,
      context: { alice: 3 },
      ops: [
        new NodeAdd('task:a1', new Dot('alice', 1)),
        new NodeAdd('task:other', new Dot('alice', 2)),
        new NodeAdd('task:a3', new Dot('alice', 3)),
      ],
    }));
    const sZane = await appendPatch(sameSetRepo, new Patch({
      writer: 'zane',
      lamport: 2,
      context: { alice: 3 },
      ops: [new NodeRemove('task:target', ['alice:2'])],
      observedFrontier: observedFrom(sameSetRepo.lane, [s1]),
    }));

    const reducedSameSet = createStateReader(reduceFastEntries([s1, sZane]));
    expect(reducedSameSet.hasNode('task:other')).toBe(false);

    let sameSetError: unknown = null;
    try {
      await sameSetRepo.recovery.verifyFrontier({ frontier: new Map([['alice', s1.sha], ['zane', sZane.sha]]) });
    } catch (error) {
      sameSetError = error;
    }
    assert(sameSetError instanceof ConeObstructedError, 'Expected ConeObstructedError on same-set cross-element remove');
    assert(sameSetError.obstruction instanceof ConeSharedDotObstruction, 'Expected ConeSharedDotObstruction');
    expect(sameSetError.obstruction.elements).toEqual(['task:other', 'task:target']);

    // 15c-ii: Cross-OR-Set ('edge' owns alice:2; zane removes 'node' with alice:2).
    const crossSetRepo = await createSpikeRepo();
    const c1 = await appendPatch(crossSetRepo, new Patch({
      writer: 'alice',
      lamport: 1,
      context: { alice: 3 },
      ops: [
        new NodeAdd('task:target', new Dot('alice', 1)),
        new NodeAdd('task:a3', new Dot('alice', 3)),
        new EdgeAdd({ from: 'task:target', to: 'task:a3', label: 'rel', dot: new Dot('alice', 2) }),
      ],
    }));
    const cZane = await appendPatch(crossSetRepo, new Patch({
      writer: 'zane',
      lamport: 2,
      context: { alice: 2 },
      ops: [new NodeRemove('task:target', ['alice:2'])],
      observedFrontier: observedFrom(crossSetRepo.lane, [c1]),
    }));

    const crossTips = new Map([['alice', c1.sha], ['zane', cZane.sha]]);
    const hCross = await crossSetRepo.recovery.verifyFrontier({ frontier: crossTips });
    const crossSupport = Support.for(hCross, crossTips);
    const crossSupportOffline = Support.for(hCross, null);

    expect((await crossSetRepo.reader.node(hCross.root, 'task:target')).isAlive()).toBe(true);
    expect(crossSupport.causalClosure).toBe('closed');
    expect(crossSupport.dotMembership).toBe('positively-refuted');
    expect(crossSupport.dotDiscrepancies).toEqual([{
      patchSha: cZane.sha,
      patchWriter: 'zane',
      writer: 'alice',
      counter: 2,
      target: { kind: 'set', set: 'node' },
      classification: 'refuted-wrong-or-set',
      witnessedInSet: 'edge',
    }]);
    expect(crossSupport.obstructionCode).toBe(E_DERIVATION_DOT_REFUTED);
    expect(crossSupport.supportsCurrentRead).toBe(false);
    expect(crossSupport.supportsHistoricalReadAt(hCross.frontier)).toBe(false);
    // Wrong-OR-Set is positively refuted even offline (liveTips === null) because the dot is already witnessed on 'edge'.
    expect(crossSupportOffline.dotMembership).toBe('positively-refuted');
    expect(crossSupportOffline.obstructionCode).toBe(E_DERIVATION_DOT_REFUTED);
  }, CASE_TIMEOUT_MS);

  it('Exp 15d: legitimately minted and subsequently removed dot remains historically verified', async () => {
    const repo = await createSpikeRepo();
    const a1 = await appendPatch(repo, new Patch({
      writer: 'alice',
      lamport: 1,
      context: { alice: 3 },
      ops: [
        new NodeAdd('task:a1', new Dot('alice', 1)),
        new NodeAdd('task:target', new Dot('alice', 2)),
        new NodeAdd('task:a3', new Dot('alice', 3)),
      ],
    }));
    const b1 = await appendPatch(repo, new Patch({
      writer: 'bob',
      lamport: 2,
      context: { alice: 2 },
      ops: [new NodeRemove('task:target', ['alice:2'])],
      observedFrontier: observedFrom(repo.lane, [a1]),
    }));
    const z1 = await appendPatch(repo, new Patch({
      writer: 'zane',
      lamport: 3,
      context: { alice: 3 },
      ops: [new NodeRemove('task:target', ['alice:2'])],
      observedFrontier: observedFrom(repo.lane, [a1, b1]),
    }));

    const tips = new Map([['alice', a1.sha], ['bob', b1.sha], ['zane', z1.sha]]);
    const h = await repo.recovery.verifyFrontier({ frontier: tips });
    const support = Support.for(h, tips);
    const claim2 = await readNodeDotClaim(repo, h.root, 'alice', 2);

    expect([...claim2.owners]).toEqual(['task:target']);
    expect(claim2.isLive()).toBe(false);
    expect(support.causalClosure).toBe('closed');
    expect(support.dotMembership).toBe('verified');
    expect(support.dotDiscrepancies).toEqual([]);
    expect(support.obstructionCode).toBeNull();
    expect(support.supportsCurrentRead).toBe(true);
    expect(support.supportsHistoricalReadAt(h.frontier)).toBe(true);
  }, CASE_TIMEOUT_MS);

  it('Exp 15e: legitimate counter gaps pass cleanly — both trailing add (15e-i) and property-only patch (15e-ii)', async () => {
    // 15e-i: trailing add after reserveAllocation gap.
    const trailingRepo = await createSpikeRepo();
    const tA1 = await appendPatch(trailingRepo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('task:a1', new Dot('alice', 1))],
    }));
    const tA2 = await appendPatch(trailingRepo, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 3 }, ops: [new NodeAdd('task:a3', new Dot('alice', 3))],
      observedFrontier: observedFrom(trailingRepo.lane, [tA1]),
    }));
    const tZane = await appendPatch(trailingRepo, new Patch({
      writer: 'zane', lamport: 3, context: { alice: 3 }, ops: [new NodeRemove('task:a3', ['alice:3'])],
      observedFrontier: observedFrom(trailingRepo.lane, [tA2]),
    }));
    const trailingTips = new Map([['alice', tA2.sha], ['zane', tZane.sha]]);
    const hTrailing = await trailingRepo.recovery.verifyFrontier({ frontier: trailingTips });
    const trailingSupport = Support.for(hTrailing, trailingTips);

    expect(trailingSupport.causalClosure).toBe('closed');
    expect(trailingSupport.dotMembership).toBe('verified');
    expect(trailingSupport.supportsCurrentRead).toBe(true);
    expect(trailingSupport.supportsHistoricalReadAt(hTrailing.frontier)).toBe(true);

    // 15e-ii: property-only patch advancing self-context to { alice: 2 } with zero add ops.
    // R1 eliminates the inverse false negative: witnessedClockCounters['alice'] === 2 while mintedMaxDots['alice'] === 1!
    const propOnlyRepo = await createSpikeRepo();
    const pA1 = await appendPatch(propOnlyRepo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('task:a1', new Dot('alice', 1))],
    }));
    const pA2 = await appendPatch(propOnlyRepo, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodePropSet('task:a1', 'v', 2)],
      observedFrontier: observedFrom(propOnlyRepo.lane, [pA1]),
    }));
    const pZane = await appendPatch(propOnlyRepo, new Patch({
      writer: 'zane', lamport: 3, context: { alice: 2 }, ops: [new NodeAdd('task:z1', new Dot('zane', 1))],
      observedFrontier: observedFrom(propOnlyRepo.lane, [pA2]),
    }));
    const propOnlyTips = new Map([['alice', pA2.sha], ['zane', pZane.sha]]);
    const hPropOnly = await propOnlyRepo.recovery.verifyFrontier({ frontier: propOnlyTips });
    const propOnlySupport = Support.for(hPropOnly, propOnlyTips);

    expect(hPropOnly.causalClosure.mintedMaxDots.get('alice')).toBe(1);
    expect(hPropOnly.causalClosure.witnessedClockCounters.get('alice')).toBe(2);
    expect(hPropOnly.causalClosure.status).toBe('closed');
    expect(hPropOnly.causalClosure.gaps).toEqual([]);
    expect(hPropOnly.dotMembership.status).toBe('verified');
    expect(hPropOnly.dotMembership.pagesRead).toBe(0);
    expect(propOnlySupport.obstructionCode).toBeNull();
    expect(propOnlySupport.supportsCurrentRead).toBe(true);
    expect(propOnlySupport.supportsHistoricalReadAt(hPropOnly.frontier)).toBe(true);
  }, CASE_TIMEOUT_MS);

  it('Exp 15f: zero extra trie storage, bounded dot-page reads, zero Support.for I/O, and fail-closed on missing ConeDotPage blob', async () => {
    const repo = await createSpikeRepo();
    const a1 = await appendPatch(repo, new Patch({
      writer: 'alice',
      lamport: 1,
      context: { alice: 2 },
      ops: [
        new NodeAdd('task:a1', new Dot('alice', 1)),
        new NodeAdd('task:a2', new Dot('alice', 2)),
      ],
    }));
    const b1 = await appendPatch(repo, new Patch({
      writer: 'bob',
      lamport: 1,
      context: { bob: 1 },
      ops: [new NodeAdd('task:b1', new Dot('bob', 1))],
    }));
    const f0 = new Map([['alice', a1.sha], ['bob', b1.sha]]);

    // 1. Add-only verifyFrontier: pagesRead === 0 and identical ConeRoot OID vs ConeIngest.rebuildFromAuthority (0 extra trie records/bytes).
    const h0 = await repo.recovery.verifyFrontier({ frontier: f0 });
    const ingest = new ConeIngest({ store: repo.store, feed: repo.feed, scope: new LaneConeScope(repo.lane) });
    const baseline = await ingest.rebuildFromAuthority(f0);
    assert(!(baseline instanceof ConeObstruction), 'Expected clean baseline rebuild');
    expect(h0.dotMembership.pagesRead).toBe(0);
    expect(h0.root.revision()).toBe(baseline.root.revision());

    // 2. Property-only delta: pagesRead === 0.
    const a2 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 3 }, ops: [new NodePropSet('task:a1', 'v', 2)],
      observedFrontier: observedFrom(repo.lane, [a1]),
    }));
    const f1 = new Map([['alice', a2.sha], ['bob', b1.sha]]);
    const h1 = await repo.recovery.extendCoverage(h0, f1);
    expect(h1.dotMembership.pagesRead).toBe(0);

    // 3. Remove delta referencing 2 dots on 1 (writer, pageIndex): pagesRead === 2 (node + edge page).
    const z1 = await appendPatch(repo, new Patch({
      writer: 'zane',
      lamport: 3,
      context: { alice: 3 },
      ops: [
        new NodeRemove('task:a1', ['alice:1']),
        new NodeRemove('task:a2', ['alice:2']),
      ],
      observedFrontier: observedFrom(repo.lane, [a2]),
    }));
    const f2 = new Map([['alice', a2.sha], ['bob', b1.sha], ['zane', z1.sha]]);
    const h2 = await repo.recovery.extendCoverage(h1, f2);
    expect(h2.dotMembership.pagesRead).toBe(2);
    expect(h2.dotMembership.status).toBe('verified');

    // 4. Remove delta across 2 distinct (writer, pageIndex) pairs (alice:0 and bob:0): pagesRead === 4 (<= 2 per unique pair).
    const z2 = await appendPatch(repo, new Patch({
      writer: 'zane',
      lamport: 4,
      context: { alice: 3, bob: 1 },
      ops: [
        new NodeRemove('task:a1', ['alice:1']),
        new NodeRemove('task:b1', ['bob:1']),
      ],
      observedFrontier: observedFrom(repo.lane, [a2, b1, z1]),
    }));
    const f3 = new Map([['alice', a2.sha], ['bob', b1.sha], ['zane', z2.sha]]);
    const h3 = await repo.recovery.extendCoverage(h2, f3);
    expect(h3.dotMembership.pagesRead).toBe(4);
    expect(h3.dotMembership.status).toBe('verified');

    const baselineF3 = await ingest.rebuildFromAuthority(f3);
    assert(!(baselineF3 instanceof ConeObstruction), 'Expected clean baseline F3 rebuild');
    expect(h3.root.revision()).toBe(baselineF3.root.revision());

    // 5. Zero patch-feed reads and zero record-store reads during Support.for(...) on ordinary reads.
    const readSpy = vi.spyOn(repo.store, 'readRecords');
    repo.feed.resetCounts();
    const support = Support.for(h3, f3);
    expect(support.supportsCurrentRead).toBe(true);
    expect(readSpy).toHaveBeenCalledTimes(0);
    expect(repo.feed.patchesDecoded).toBe(0);
    expect(repo.feed.rangesListed).toBe(0);
    expect(repo.feed.patchAtCalls).toBe(0);
    readSpy.mockRestore();

    // 6. Fail-closed storage errors when a referenced ConeDotPage blob is missing or store is unavailable:
    // (a) Missing Git blob throws PersistenceError(E_MISSING_OBJECT) (GitConeStoreHost passes non-transient errors through).
    const dotTreeLines = execFileSync('git', ['ls-tree', '-r', h3.root.revision(), 'd'], {
      cwd: repo.directory,
      encoding: 'utf8',
    }).trim().split('\n');
    const firstBlobOid = dotTreeLines[0]?.split(/\s+/u)[2];
    assert(firstBlobOid !== undefined && /^[0-9a-f]{40}$/u.test(firstBlobOid), 'Expected a real ConeDotPage blob OID');
    const brokenRepo = await createSpikeRepo();
    copyRootWithoutBlob(repo.directory, brokenRepo.directory, h3.root.revision(), firstBlobOid);

    await expect(
      ExactDotMembershipWitness.fromGenesis([z2], brokenRepo.store, h3.root),
    ).rejects.toMatchObject({
      name: PersistenceError.name,
      code: PersistenceError.E_MISSING_OBJECT,
    });

    // (b) Transient ConeStoreUnavailableError from store.readRecords also propagates fail-closed.
    const unavailableSpy = vi.spyOn(repo.store, 'readRecords').mockRejectedValueOnce(
      new ConeStoreUnavailableError('read a blob', new PersistenceError('transient', PersistenceError.E_MISSING_OBJECT)),
    );
    try {
      await expect(
        ExactDotMembershipWitness.fromGenesis([z2], repo.store, h3.root),
      ).rejects.toBeInstanceOf(ConeStoreUnavailableError);
    } finally {
      unavailableSpy.mockRestore();
    }

    console.log('SPIKE_1435_EXP15F_COSTS', JSON.stringify({
      rootMatchesBaselineF0: h0.root.revision() === baseline.root.revision(),
      rootMatchesBaselineF3: h3.root.revision() === baselineF3.root.revision(),
      addOnlyPagesRead: h0.dotMembership.pagesRead,
      propOnlyDeltaPagesRead: h1.dotMembership.pagesRead,
      onePageRemovePagesRead: h2.dotMembership.pagesRead,
      twoPageRemovePagesRead: h3.dotMembership.pagesRead,
      supportForRecordReads: 0,
      supportForFeedReads: 0,
      missingDotPageBlobOid: firstBlobOid,
      missingDotPageError: PersistenceError.E_MISSING_OBJECT,
      transientStoreError: 'ConeStoreUnavailableError',
    }));
  }, CASE_TIMEOUT_MS);
});
