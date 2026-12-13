import { afterEach, assert, describe, expect, it } from 'vitest';
import type PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import ConeObstructedError from '../../../src/domain/errors/ConeObstructedError.ts';
import { applyFast, WarpState } from '../../../src/domain/services/JoinReducer.ts';
import ConeRecordKey from '../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeSharedDotObstruction from '../../../src/domain/services/cone/ConeSharedDotObstruction.ts';
import {
  E_DERIVATION_CAUSAL_GAP,
  Support,
} from '../../../src/domain/services/cone/recovery/DerivationSupportAssessment.ts';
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

async function readNodeDotClaim(repo: SpikeRepository, root: Parameters<SpikeRepository['reader']['records']>[0], writerId: string, counter: number) {
  const key = ConeRecordKey.forDotPage('node', writerId, 0);
  const snapshot = await repo.reader.records(root, [key]);
  return snapshot.dotPage('node', writerId, 0).claim(counter);
}

describe('Spike #1435 Experiment 15: Sparse causal evidence and dot identity (unmodified e43d0cfdf)', () => {
  afterEach(disposeSpikeRepos);

  it('Exp 15a: referenced dot never minted — ConeFold leaves unowned remover claim and CausalClosureWitness falsely certifies closed', async () => {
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

    // Subcase 15a-i: a2 carries context { alice: 3 }; zane references unminted alice:2 with context { alice: 2 }.
    // recordRequirement keeps required=3 from a2, silently discarding zane's explicit reference to unminted counter 2.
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
    const claimCtx2 = await readNodeDotClaim(repo, hCtx2.root, 'alice', 2);

    // Subcase 15a-ii: separate writer 'zane3' carries context { alice: 3 } alongside observedDots: ['alice:2'].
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

    // Subcase 15a-iii: a2 has empty context {} so requiredMaxDots['alice'] is literally 2 (from zane),
    // yet mintedMaxDots['alice'] = 3 >= 2 STILL falsely certifies 'closed'.
    const bareRepo = await createSpikeRepo();
    await appendPatch(bareRepo, new Patch({
      writer: 'alice', lamport: 1, context: {}, ops: [new NodeAdd('task:a1', new Dot('alice', 1))],
    }));
    const bareA2 = await appendPatch(bareRepo, new Patch({
      writer: 'alice', lamport: 2, context: {}, ops: [new NodeAdd('task:a3', new Dot('alice', 3))],
    }));
    const bareZane = await appendPatch(bareRepo, new Patch({
      writer: 'zane',
      lamport: 3,
      context: { alice: 2 },
      ops: [new NodeRemove('task:target', ['alice:2'])],
      observedFrontier: observedFrom(bareRepo.lane, [bareA2]),
    }));
    const bareTips = new Map([['alice', bareA2.sha], ['zane', bareZane.sha]]);
    const hBare = await bareRepo.recovery.verifyFrontier({ frontier: bareTips });
    const supportBare = Support.for(hBare, bareTips);

    console.log('SPIKE_1435_EXP15A', JSON.stringify({
      ctx2WithAliceCtx3: {
        mintedMaxAlice: hCtx2.causalClosure.mintedMaxDots.get('alice'),
        requiredMaxAlice: hCtx2.causalClosure.requiredMaxDots.get('alice'),
        status: hCtx2.causalClosure.status,
        gaps: hCtx2.causalClosure.gaps,
        supportsCurrentRead: supportCtx2.supportsCurrentRead,
        supportsHistoricalRead: supportCtx2.supportsHistoricalReadAt(hCtx2.frontier),
        dotClaim2Owners: [...claimCtx2.owners],
        dotClaim2Removers: [...claimCtx2.removers],
      },
      ctx3: {
        mintedMaxAlice: hCtx3.causalClosure.mintedMaxDots.get('alice'),
        requiredMaxAlice: hCtx3.causalClosure.requiredMaxDots.get('alice'),
        status: hCtx3.causalClosure.status,
        gaps: hCtx3.causalClosure.gaps,
        supportsCurrentRead: supportCtx3.supportsCurrentRead,
        supportsHistoricalRead: supportCtx3.supportsHistoricalReadAt(hCtx3.frontier),
      },
      bareCtx2: {
        mintedMaxAlice: hBare.causalClosure.mintedMaxDots.get('alice'),
        requiredMaxAlice: hBare.causalClosure.requiredMaxDots.get('alice'),
        status: hBare.causalClosure.status,
        gaps: hBare.causalClosure.gaps,
        supportsCurrentRead: supportBare.supportsCurrentRead,
        supportsHistoricalRead: supportBare.supportsHistoricalReadAt(hBare.frontier),
      },
    }));

    // Documented counterexamples on unmodified e43d0cfdf:
    // 1. ConeFold admits Z_1, recording an unowned remover claim on counter 2.
    expect([...claimCtx2.owners]).toEqual([]);
    expect([...claimCtx2.removers]).toEqual(['task:target']);
    // 2. Even when requiredMaxDots['alice'] is literally 2 (bareCtx2), mintedMaxDots['alice'] = 3 >= 2 falsely certifies 'closed'.
    expect(hBare.causalClosure.mintedMaxDots.get('alice')).toBe(3);
    expect(hBare.causalClosure.requiredMaxDots.get('alice')).toBe(2);
    expect(hBare.causalClosure.status).toBe('closed');
    expect(hBare.causalClosure.gaps).toEqual([]);
    expect(supportBare.supportsCurrentRead).toBe(true);
    expect(supportBare.supportsHistoricalReadAt(hBare.frontier)).toBe(true);
    // 3. When either a2 or zane3 carries context { alice: 3 }, recordRequirement keeps required=3, erasing the reference to 2.
    expect(hCtx2.causalClosure.requiredMaxDots.get('alice')).toBe(3);
    expect(hCtx2.causalClosure.status).toBe('closed');
    expect(supportCtx2.supportsCurrentRead).toBe(true);
    expect(supportCtx2.supportsHistoricalReadAt(hCtx2.frontier)).toBe(true);
    expect(hCtx3.causalClosure.requiredMaxDots.get('alice')).toBe(3);
    expect(hCtx3.causalClosure.status).toBe('closed');
    expect(supportCtx3.supportsCurrentRead).toBe(true);
    expect(supportCtx3.supportsHistoricalReadAt(hCtx3.frontier)).toBe(true);
  }, CASE_TIMEOUT_MS);

  it('Exp 15b: referenced dot minted outside captured frontier (non-monotone pre-#1013 chain) escapes dot check', async () => {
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
    const a3 = await appendPatch(repo, new Patch({
      writer: 'alice',
      lamport: 3,
      context: { alice: 3 },
      ops: [new NodeAdd('task:a2', new Dot('alice', 2))],
      observedFrontier: observedFrom(repo.lane, [a2]),
    }));

    // 15b-i: legacy/uncausal zane without observedFrontier referencing alice:2 minted in omitted A_3.
    const zLegacy = await appendPatch(repo, new Patch({
      writer: 'zane',
      lamport: 4,
      context: { alice: 2 },
      ops: [new NodeRemove('task:a2', ['alice:2'])],
    }));
    const fTornLegacy = new Map([['alice', a2.sha], ['zane', zLegacy.sha]]);
    const hTornLegacy = await repo.recovery.verifyFrontier({ frontier: fTornLegacy });
    const supportTornLegacy = Support.for(hTornLegacy, fTornLegacy);

    // Extend to complete frontier including A_3 and observe task:a2 tombstoned on arrival.
    const fCompleteLegacy = new Map([['alice', a3.sha], ['zane', zLegacy.sha]]);
    const hCompleteLegacy = await repo.recovery.extendCoverage(hTornLegacy, fCompleteLegacy);
    const a2NodeAfterExtend = await repo.reader.node(hCompleteLegacy.root, 'task:a2');

    // 15b-ii: zane with observedFrontier: [A_3] at the same torn cut F_torn = { alice: A_2, zaneObs: Z_obs }.
    const zObserved = await appendPatch(repo, new Patch({
      writer: 'zaneobs',
      lamport: 4,
      context: { alice: 2 },
      ops: [new NodeRemove('task:a2', ['alice:2'])],
      observedFrontier: observedFrom(repo.lane, [a3]),
    }));
    const fTornObserved = new Map([['alice', a2.sha], ['zaneobs', zObserved.sha]]);
    const hTornObserved = await repo.recovery.verifyFrontier({ frontier: fTornObserved });
    const supportTornObserved = Support.for(hTornObserved, fTornObserved);

    console.log('SPIKE_1435_EXP15B', JSON.stringify({
      legacyTorn: {
        mintedMaxAlice: hTornLegacy.causalClosure.mintedMaxDots.get('alice'),
        status: hTornLegacy.causalClosure.status,
        gaps: hTornLegacy.causalClosure.gaps,
        supportsCurrentRead: supportTornLegacy.supportsCurrentRead,
        supportsHistoricalRead: supportTornLegacy.supportsHistoricalReadAt(hTornLegacy.frontier),
        taskA2AliveAfterExtend: a2NodeAfterExtend.isAlive(),
      },
      observedTorn: {
        mintedMaxAlice: hTornObserved.causalClosure.mintedMaxDots.get('alice'),
        status: hTornObserved.causalClosure.status,
        gaps: hTornObserved.causalClosure.gaps,
        supportsCurrentRead: supportTornObserved.supportsCurrentRead,
      },
    }));

    // 15b-i counterexample: unmodified CausalClosureWitness falsely certifies the torn cut closed!
    expect(hTornLegacy.causalClosure.mintedMaxDots.get('alice')).toBe(3);
    expect(hTornLegacy.causalClosure.status).toBe('closed');
    expect(hTornLegacy.causalClosure.gaps).toEqual([]);
    expect(supportTornLegacy.supportsCurrentRead).toBe(true);
    expect(supportTornLegacy.supportsHistoricalReadAt(hTornLegacy.frontier)).toBe(true);
    expect(a2NodeAfterExtend.isAlive()).toBe(false);

    // 15b-ii: lamport check catches missing A_3 (covered 2 < required 3), while dot check STILL misses it!
    expect(hTornObserved.causalClosure.status).toBe('torn-causal-gap');
    expect(hTornObserved.causalClosure.gaps).toEqual([{
      patchSha: zObserved.sha,
      patchWriter: 'zaneobs',
      writer: 'alice',
      dimension: 'lamport',
      required: 3,
      covered: 2,
    }]);
    expect(hTornObserved.causalClosure.gaps.some((gap) => gap.dimension === 'dot')).toBe(false);
    expect(supportTornObserved.obstructionCode).toBe(E_DERIVATION_CAUSAL_GAP);
    expect(supportTornObserved.supportsCurrentRead).toBe(false);
  }, CASE_TIMEOUT_MS);

  it('Exp 15c: referenced dot minted for a different entity (same OR-Set vs cross OR-Set)', async () => {
    // 15c-i: Same OR-Set ('node'), different node ('task:other' owns alice:2; zane removes 'task:target' with alice:2).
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

    // JoinReducer (applyFast): #1120 / #1124 F1 global OR-Set tombstone hides 'task:other'.
    const reducedSameSet = createStateReader(reduceFastEntries([s1, sZane]));
    expect(reducedSameSet.hasNode('task:a1')).toBe(true);
    expect(reducedSameSet.hasNode('task:other')).toBe(false);
    expect(reducedSameSet.hasNode('task:a3')).toBe(true);

    // ConeFold (ConeDotLedger.settle): refuses same-set cross-element remove with ConeSharedDotObstruction.
    let sameSetError: unknown = null;
    try {
      await sameSetRepo.recovery.verifyFrontier({
        frontier: new Map([['alice', s1.sha], ['zane', sZane.sha]]),
      });
    } catch (error) {
      sameSetError = error;
    }
    assert(sameSetError instanceof ConeObstructedError, 'Expected ConeObstructedError on same-set cross-element remove');
    assert(sameSetError.obstruction instanceof ConeSharedDotObstruction, 'Expected ConeSharedDotObstruction');
    expect(sameSetError.obstruction.set).toBe('node');
    expect(sameSetError.obstruction.dot.writerId).toBe('alice');
    expect(sameSetError.obstruction.dot.counter).toBe(2);
    expect(sameSetError.obstruction.elements).toEqual(['task:other', 'task:target']);

    // 15c-ii: Cross-OR-Set ('edge' owns alice:2 per OrdinalGeometry.ts:27; zane issues NodeRemove on 'node' OR-Set).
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
    const crossNodeClaim2 = await readNodeDotClaim(crossSetRepo, hCross.root, 'alice', 2);
    const crossEdgeSnapshot = await crossSetRepo.reader.records(hCross.root, [ConeRecordKey.forDotPage('edge', 'alice', 0)]);
    const crossEdgeClaim2 = crossEdgeSnapshot.dotPage('edge', 'alice', 0).claim(2);

    console.log('SPIKE_1435_EXP15C', JSON.stringify({
      sameSet: {
        joinReducerHidesTaskOther: !reducedSameSet.hasNode('task:other'),
        coneObstructionCode: sameSetError.obstruction.code,
        coneObstructionElements: sameSetError.obstruction.elements,
      },
      crossSet: {
        taskTargetAlive: (await crossSetRepo.reader.node(hCross.root, 'task:target')).isAlive(),
        nodePageClaim2Owners: [...crossNodeClaim2.owners],
        nodePageClaim2Removers: [...crossNodeClaim2.removers],
        edgePageClaim2Owners: [...crossEdgeClaim2.owners],
        edgePageClaim2Removers: [...crossEdgeClaim2.removers],
        causalStatus: hCross.causalClosure.status,
        causalGaps: hCross.causalClosure.gaps,
        supportsCurrentRead: crossSupport.supportsCurrentRead,
      },
    }));

    // Documented cross-OR-Set counterexample on unmodified e43d0cfdf:
    // ConeDotLedger partitions pages by set ('node' vs 'edge'), admitting an unowned 'node' remover claim,
    // while set-blind CausalClosureWitness merges edge and node dots into mintedMaxDots['alice'] = 3.
    expect((await crossSetRepo.reader.node(hCross.root, 'task:target')).isAlive()).toBe(true);
    expect([...crossNodeClaim2.owners]).toEqual([]);
    expect([...crossNodeClaim2.removers]).toEqual(['task:target']);
    expect(crossEdgeClaim2.owners.size).toBe(1);
    expect([...crossEdgeClaim2.removers]).toEqual([]);
    expect(hCross.causalClosure.status).toBe('closed');
    expect(hCross.causalClosure.gaps).toEqual([]);
    expect(crossSupport.supportsCurrentRead).toBe(true);
  }, CASE_TIMEOUT_MS);

  it('Exp 15d: referenced dot legitimately minted and subsequently removed remains historically owned on ConeDotPage', async () => {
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
    const reduced = createStateReader(reduceFastEntries([a1, b1, z1]));

    expect(reduced.hasNode('task:target')).toBe(false);
    expect((await repo.reader.node(h.root, 'task:target')).isAlive()).toBe(false);
    expect(h.causalClosure.status).toBe('closed');
    expect(h.causalClosure.gaps).toEqual([]);
    expect(support.supportsCurrentRead).toBe(true);
    expect(support.supportsHistoricalReadAt(h.frontier)).toBe(true);

    // Historical minting evidence remains in ConeDotPage.claim(2).owners even though isLive() === false.
    expect([...claim2.owners]).toEqual(['task:target']);
    expect([...claim2.removers]).toEqual(['task:target']);
    expect(claim2.isLive()).toBe(false);
  }, CASE_TIMEOUT_MS);

  it('Exp 15e: legitimate counter gaps — trailing add passes, while property-only patch exposes inverse false-negative counterexample', async () => {
    // 15e-i: Legitimate gap (counter 2 wasted via reserveAllocation) followed by trailing add alice:3.
    const trailingRepo = await createSpikeRepo();
    const tA1 = await appendPatch(trailingRepo, new Patch({
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('task:a1', new Dot('alice', 1))],
    }));
    const tA2 = await appendPatch(trailingRepo, new Patch({
      writer: 'alice',
      lamport: 2,
      context: { alice: 3 },
      ops: [new NodeAdd('task:a3', new Dot('alice', 3))],
      observedFrontier: observedFrom(trailingRepo.lane, [tA1]),
    }));
    const tZane = await appendPatch(trailingRepo, new Patch({
      writer: 'zane',
      lamport: 3,
      context: { alice: 3 },
      ops: [new NodeRemove('task:a3', ['alice:3'])],
      observedFrontier: observedFrom(trailingRepo.lane, [tA2]),
    }));

    const trailingTips = new Map([['alice', tA2.sha], ['zane', tZane.sha]]);
    const hTrailing = await trailingRepo.recovery.verifyFrontier({ frontier: trailingTips });
    const trailingSupport = Support.for(hTrailing, trailingTips);
    const trailingReduced = createStateReader(reduceFastEntries([tA1, tA2, tZane]));

    expect(trailingReduced.hasNode('task:a1')).toBe(true);
    expect(trailingReduced.hasNode('task:a3')).toBe(false);
    expect((await trailingRepo.reader.node(hTrailing.root, 'task:a3')).isAlive()).toBe(false);
    expect(hTrailing.causalClosure.status).toBe('closed');
    expect(trailingSupport.supportsCurrentRead).toBe(true);
    expect(trailingSupport.supportsHistoricalReadAt(hTrailing.frontier)).toBe(true);

    // 15e-ii (Inverse counterexample): alice mints alice:1 in A_1, advances context to { alice: 2 }
    // in a property-only patch A_2 (zero add ops — e.g. reserved counter with no trailing add),
    // and zane observes A_2 with context { alice: 2 } in Z_1.
    const propOnlyRepo = await createSpikeRepo();
    const pA1 = await appendPatch(propOnlyRepo, new Patch({
      writer: 'alice',
      lamport: 1,
      context: { alice: 1 },
      ops: [new NodeAdd('task:a1', new Dot('alice', 1))],
    }));
    const pA2 = await appendPatch(propOnlyRepo, new Patch({
      writer: 'alice',
      lamport: 2,
      context: { alice: 2 },
      ops: [new NodePropSet('task:a1', 'v', 2)],
      observedFrontier: observedFrom(propOnlyRepo.lane, [pA1]),
    }));
    const pZane = await appendPatch(propOnlyRepo, new Patch({
      writer: 'zane',
      lamport: 3,
      context: { alice: 2 },
      ops: [new NodeAdd('task:z1', new Dot('zane', 1))],
      observedFrontier: observedFrom(propOnlyRepo.lane, [pA2]),
    }));

    const propOnlyTips = new Map([['alice', pA2.sha], ['zane', pZane.sha]]);
    const hPropOnly = await propOnlyRepo.recovery.verifyFrontier({ frontier: propOnlyTips });
    const propOnlySupport = Support.for(hPropOnly, propOnlyTips);
    const propOnlyReduced = createStateReader(reduceFastEntries([pA1, pA2, pZane]));

    console.log('SPIKE_1435_EXP15E', JSON.stringify({
      trailingAdd: {
        status: hTrailing.causalClosure.status,
        supportsCurrentRead: trailingSupport.supportsCurrentRead,
      },
      propOnlyGap: {
        mintedMaxAlice: hPropOnly.causalClosure.mintedMaxDots.get('alice'),
        requiredMaxAlice: hPropOnly.causalClosure.requiredMaxDots.get('alice'),
        status: hPropOnly.causalClosure.status,
        gaps: hPropOnly.causalClosure.gaps,
        obstructionCode: propOnlySupport.obstructionCode,
        supportsCurrentRead: propOnlySupport.supportsCurrentRead,
        supportsHistoricalRead: propOnlySupport.supportsHistoricalReadAt(hPropOnly.frontier),
      },
    }));

    // Complete, valid gapped history reduces cleanly in both JoinReducer and ConeFold...
    expect(propOnlyReduced.getNodeProps('task:a1')).toEqual({ v: 2 });
    expect((await propOnlyRepo.reader.neighbourhood(hPropOnly.root, 'task:a1')).getNodeProps('task:a1')).toEqual({ v: 2 });
    // ...yet unmodified e43d0cfdf CausalClosureWitness FALSELY rejects it as 'torn-causal-gap'!
    expect(hPropOnly.causalClosure.mintedMaxDots.get('alice')).toBe(1);
    expect(hPropOnly.causalClosure.requiredMaxDots.get('alice')).toBe(2);
    expect(hPropOnly.causalClosure.status).toBe('torn-causal-gap');
    expect(hPropOnly.causalClosure.gaps).toEqual([{
      patchSha: pA2.sha,
      patchWriter: 'alice',
      writer: 'alice',
      dimension: 'dot',
      required: 2,
      covered: 1,
    }]);
    expect(propOnlySupport.obstructionCode).toBe(E_DERIVATION_CAUSAL_GAP);
    expect(propOnlySupport.supportsCurrentRead).toBe(false);
    expect(propOnlySupport.supportsHistoricalReadAt(hPropOnly.frontier)).toBe(false);
  }, CASE_TIMEOUT_MS);
});
