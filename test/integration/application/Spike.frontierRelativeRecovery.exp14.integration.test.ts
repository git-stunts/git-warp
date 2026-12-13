import { afterEach, describe, expect, it } from 'vitest';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import {
  E_DERIVATION_CAUSAL_GAP,
  E_DERIVATION_CAUSAL_UNWITNESSED,
  Support,
} from '../../../src/domain/services/cone/recovery/DerivationSupportAssessment.ts';
import VerifiedDerivationHologram from '../../../src/domain/services/cone/recovery/VerifiedDerivationHologram.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../src/domain/types/ops/NodeRemove.ts';
import {
  appendPatch,
  createSpikeRepo,
  disposeSpikeRepos,
  entityAdmissionPatch,
  observedFrom,
} from '../../helpers/FrontierRelativeRecoveryFixture.ts';

const CASE_TIMEOUT_MS = 120_000;

describe('Spike #1435 Experiment 14: Self-consistent but causally impossible support', () => {
  afterEach(disposeSpikeRepos);

  it('Exp 14a: Support.for(hTorn, liveTipsTorn) exposes frontier-equality tautology and blocks support via causalClosure', async () => {
    const repo = await createSpikeRepo();
    const alice1 = await appendPatch(repo, entityAdmissionPatch({
      writer: 'alice', lamport: 1, dotCounter: 1, subject: 'task:dep', properties: { phase: 'init' },
    }));
    const bob1 = await appendPatch(repo, entityAdmissionPatch({
      writer: 'bob', lamport: 1, dotCounter: 1, subject: 'task:bob', properties: { phase: 'ok' },
    }));
    const h0 = await repo.recovery.verifyFrontier({
      frontier: new Map([['alice', alice1.sha], ['bob', bob1.sha]]),
    });

    const alice2 = await appendPatch(repo, new Patch({
      writer: 'alice',
      lamport: 2,
      context: { alice: 1 },
      ops: [
        new NodeAdd('task:child', new Dot('alice', 2)),
        new NodePropSet('task:dep', 'phase', 'ready'),
      ],
      observedFrontier: observedFrom(repo.lane, [alice1]),
    }));
    const zane1 = await appendPatch(repo, new Patch({
      writer: 'zane',
      lamport: 3,
      context: { alice: 2 },
      ops: [
        new NodeAdd('task:zane', new Dot('zane', 1)),
        new EdgeAdd({ from: 'task:zane', to: 'task:child', label: 'depends-on', dot: new Dot('zane', 2) }),
      ],
      observedFrontier: observedFrom(repo.lane, [alice2]),
    }));

    const liveTipsTorn = new Map([['alice', alice1.sha], ['bob', bob1.sha], ['zane', zane1.sha]]);
    const hTorn = await repo.recovery.extendCoverage(h0, liveTipsTorn);
    const support = Support.for(hTorn, liveTipsTorn);

    console.log('SPIKE_1435_EXP14A_TORN_SUPPORT', JSON.stringify({
      historicalVerification: support.historicalVerification,
      lawCompatibility: support.lawCompatibility,
      lawMatch: support.lawMatch,
      coveredWriters: support.coveredWriters,
      uncoveredWriters: support.uncoveredWriters,
      staleWriters: support.staleWriters,
      removedWriters: support.removedWriters,
      completeness: support.completeness,
      currency: support.currency,
      disagreement: support.disagreement,
      causalClosure: support.causalClosure,
      causalGaps: support.causalGaps,
      obstructionCode: support.obstructionCode,
      supportsCurrentRead: support.supportsCurrentRead,
      supportsHistoricalReadAtTorn: support.supportsHistoricalReadAt(hTorn.frontier),
      blocksAbsenceProof: support.blocksAbsenceProof,
      blocksEntityScan: support.blocksEntityScan,
    }));

    // Frontier-equality dimensions are tautologically green against the same torn sample.
    expect(support.historicalVerification).toBe('verified');
    expect(support.lawCompatibility).toBe('compatible');
    expect(support.lawMatch).toBe(true);
    expect(support.coveredWriters).toEqual(['alice', 'bob', 'zane']);
    expect(support.uncoveredWriters).toEqual([]);
    expect(support.staleWriters).toEqual([]);
    expect(support.removedWriters).toEqual([]);
    expect(support.completeness).toBe('complete');
    expect(support.currency).toBe('current');
    expect(support.disagreement).toBe('none');

    // Independent causalClosure gate blocks BOTH current and historical support fail-closed.
    expect(support.causalClosure).toBe('torn-causal-gap');
    expect(support.causalGaps).toEqual([
      { patchSha: zane1.sha, patchWriter: 'zane', writer: 'alice', dimension: 'dot', required: 2, covered: 1 },
      { patchSha: zane1.sha, patchWriter: 'zane', writer: 'alice', dimension: 'lamport', required: 2, covered: 1 },
    ]);
    expect(support.obstructionCode).toBe(E_DERIVATION_CAUSAL_GAP);
    expect(support.supportsCurrentRead).toBe(false);
    expect(support.supportsHistoricalReadAt(hTorn.frontier)).toBe(false);
    expect(support.blocksAbsenceProof).toBe(true);
    expect(support.blocksEntityScan).toBe(true);

    // Extending with the missing causal prerequisite heals the gap and restores full support.
    const liveTipsHealed = new Map([['alice', alice2.sha], ['bob', bob1.sha], ['zane', zane1.sha]]);
    const hHealed = await repo.recovery.extendCoverage(hTorn, liveTipsHealed);
    const healedSupport = Support.for(hHealed, liveTipsHealed);
    expect(healedSupport.causalClosure).toBe('closed');
    expect(healedSupport.causalGaps).toEqual([]);
    expect(healedSupport.obstructionCode).toBeNull();
    expect(healedSupport.supportsCurrentRead).toBe(true);
    expect(healedSupport.supportsHistoricalReadAt(hHealed.frontier)).toBe(true);
  }, CASE_TIMEOUT_MS);

  it('Exp 14b: causally closed consistent cut is strictly weaker than physical snapshot linearizability', async () => {
    const repo = await createSpikeRepo();
    // Physical progression: {} -> {alice: A_1} -> {alice: A_2} -> {alice: A_2, zane: Z_1}.
    const alice1 = await appendPatch(repo, entityAdmissionPatch({
      writer: 'alice', lamport: 1, dotCounter: 1, subject: 'task:a1', properties: { step: 1 },
    }));
    const alice2 = await appendPatch(repo, new Patch({
      writer: 'alice',
      lamport: 2,
      context: { alice: 1 },
      ops: [new NodePropSet('task:a1', 'step', 2)],
      observedFrontier: observedFrom(repo.lane, [alice1]),
    }));
    // Independent writer zane commits Z_1 without observing A_2 (empty context, no observedFrontier).
    const zane1 = await appendPatch(repo, entityAdmissionPatch({
      writer: 'zane', lamport: 1, dotCounter: 1, subject: 'task:z1', properties: { independent: true },
    }));

    // Cut {alice: A_1, zane: Z_1} never physically existed at any wall-clock instant, yet is causally closed.
    const liveTipsSkew = new Map([['alice', alice1.sha], ['zane', zane1.sha]]);
    const liveTipsActual = new Map([['alice', alice2.sha], ['zane', zane1.sha]]);
    const hSkew = await repo.recovery.verifyFrontier({ frontier: liveTipsSkew });

    const historicalSupport = Support.for(hSkew, null, { targetFrontier: hSkew.frontier });
    expect(historicalSupport.causalClosure).toBe('closed');
    expect(historicalSupport.completeness).toBe('complete');
    expect(historicalSupport.currency).toBe('unestablished');
    expect(historicalSupport.supportsHistoricalReadAt(hSkew.frontier)).toBe(true);
    expect(historicalSupport.supportsCurrentRead).toBe(false);

    // Re-checking against actual repository tips at delivery catches non-quiescent skew.
    const deliverySupport = Support.for(hSkew, liveTipsSkew, { liveTipsAfter: liveTipsActual });
    expect(deliverySupport.causalClosure).toBe('closed');
    expect(deliverySupport.completeness).toBe('complete');
    expect(deliverySupport.currency).toBe('sample-stale');
    expect(deliverySupport.supportsCurrentRead).toBe(false);
    expect(deliverySupport.supportsHistoricalReadAt(hSkew.frontier)).toBe(true);
  }, CASE_TIMEOUT_MS);

  it('Exp 14c: incomplete-audit-input evasion probes (unwitnessed, delta laundering, omitted writer, Lamport-vs-dot skew)', async () => {
    const repo = await createSpikeRepo();
    const alice1 = await appendPatch(repo, entityAdmissionPatch({
      writer: 'alice', lamport: 1, dotCounter: 1, subject: 'task:dep', properties: { v: 1 },
    }));
    const bob1 = await appendPatch(repo, entityAdmissionPatch({
      writer: 'bob', lamport: 1, dotCounter: 1, subject: 'task:bob', properties: { v: 1 },
    }));
    const h0 = await repo.recovery.verifyFrontier({
      frontier: new Map([['alice', alice1.sha], ['bob', bob1.sha]]),
    });
    const alice2 = await appendPatch(repo, new Patch({
      writer: 'alice',
      lamport: 2,
      context: { alice: 1 },
      ops: [new NodeAdd('task:child', new Dot('alice', 2))],
      observedFrontier: observedFrom(repo.lane, [alice1]),
    }));
    const zane1 = await appendPatch(repo, new Patch({
      writer: 'zane',
      lamport: 3,
      context: { alice: 2 },
      ops: [new NodeAdd('task:zane', new Dot('zane', 1))],
      observedFrontier: observedFrom(repo.lane, [alice2]),
    }));
    const liveTipsTorn = new Map([['alice', alice1.sha], ['bob', bob1.sha], ['zane', zane1.sha]]);
    const hTorn = await repo.recovery.extendCoverage(h0, liveTipsTorn);

    // Probe 1: Manually constructed hologram without a genesis witness defaults fail-closed to 'unwitnessed'.
    const unwitnessed = new VerifiedDerivationHologram({
      lane: hTorn.lane,
      stored: hTorn.stored,
      admissionLaw: hTorn.admissionLaw,
      derivationLaw: hTorn.derivationLaw,
      predecessorRevision: null,
      derivationRef: null,
      patchesValidated: 3,
    });
    const unwitnessedSupport = Support.for(unwitnessed, liveTipsTorn);
    expect(unwitnessedSupport.causalClosure).toBe('unwitnessed');
    expect(unwitnessedSupport.obstructionCode).toBe(E_DERIVATION_CAUSAL_UNWITNESSED);
    expect(unwitnessedSupport.supportsCurrentRead).toBe(false);
    expect(unwitnessedSupport.supportsHistoricalReadAt(unwitnessed.frontier)).toBe(false);
    await expect(repo.recovery.extendCoverage(unwitnessed, liveTipsTorn)).rejects.toMatchObject({
      code: E_DERIVATION_CAUSAL_UNWITNESSED,
    });

    // Probe 2: Incremental delta laundering — extending hTorn with a clean delta [bob2] MUST preserve the alice gap.
    const bob2 = await appendPatch(repo, new Patch({
      writer: 'bob',
      lamport: 2,
      context: { bob: 1 },
      ops: [new NodePropSet('task:bob', 'v', 2)],
      observedFrontier: observedFrom(repo.lane, [bob1]),
    }));
    const liveTipsLaunder = new Map([['alice', alice1.sha], ['bob', bob2.sha], ['zane', zane1.sha]]);
    repo.feed.resetCounts();
    const hStillTorn = await repo.recovery.extendCoverage(hTorn, liveTipsLaunder);
    expect(repo.feed.patchesDecoded).toBe(1);
    expect(repo.feed.writersQueried).toEqual(['bob']);
    const launderSupport = Support.for(hStillTorn, liveTipsLaunder);
    expect(launderSupport.causalClosure).toBe('torn-causal-gap');
    expect(launderSupport.obstructionCode).toBe(E_DERIVATION_CAUSAL_GAP);
    expect(launderSupport.supportsCurrentRead).toBe(false);
    expect(launderSupport.supportsHistoricalReadAt(hStillTorn.frontier)).toBe(false);
    expect(launderSupport.causalGaps.some((gap) => gap.writer === 'alice' && gap.patchWriter === 'zane')).toBe(true);

    // Probe 3: Completely omitted writer — carol is absent from frontier.entries(), yet zane depends on carol@1.
    const omitRepo = await createSpikeRepo();
    const a1 = await appendPatch(omitRepo, entityAdmissionPatch({ writer: 'alice', lamport: 1, dotCounter: 1, subject: 'task:a' }));
    const carol1 = await appendPatch(omitRepo, entityAdmissionPatch({ writer: 'carol', lamport: 1, dotCounter: 1, subject: 'task:carol' }));
    const zaneDependsCarol = await appendPatch(omitRepo, new Patch({
      writer: 'zane',
      lamport: 2,
      context: { carol: 1 },
      ops: [new NodeAdd('task:z-carol', new Dot('zane', 1))],
      observedFrontier: observedFrom(omitRepo.lane, [carol1]),
    }));
    const liveTipsOmitted = new Map([['alice', a1.sha], ['zane', zaneDependsCarol.sha]]);
    const hOmitted = await omitRepo.recovery.verifyFrontier({ frontier: liveTipsOmitted });
    const omitSupport = Support.for(hOmitted, liveTipsOmitted);
    expect(omitSupport.completeness).toBe('complete');
    expect(omitSupport.causalClosure).toBe('torn-causal-gap');
    expect(omitSupport.obstructionCode).toBe(E_DERIVATION_CAUSAL_GAP);
    expect(omitSupport.causalGaps).toEqual([
      { patchSha: zaneDependsCarol.sha, patchWriter: 'zane', writer: 'carol', dimension: 'dot', required: 1, covered: 0 },
      { patchSha: zaneDependsCarol.sha, patchWriter: 'zane', writer: 'carol', dimension: 'lamport', required: 1, covered: 0 },
    ]);
    expect(omitSupport.supportsCurrentRead).toBe(false);
    expect(omitSupport.supportsHistoricalReadAt(hOmitted.frontier)).toBe(false);

    // Probe 4: Lamport-vs-dot skew + op-level observedDots evasion.
    // bob advances Lamport to 10; alice mints ONLY Dot('alice', 1) at lamport=11 and Dot('alice', 2) at lamport=12.
    // zane removes Dot('alice', 2) (and cites context { alice: 2 }) WITHOUT observedFrontier.
    // Covered Lamport for alice is 11 > 2, so a Lamport check would falsely pass; mintedMaxDots['alice']=1 < 2 catches it!
    const skewRepo = await createSpikeRepo();
    const bobHigh = await appendPatch(skewRepo, new Patch({
      writer: 'bob', lamport: 10, context: {}, ops: [new NodeAdd('task:bob-hi', new Dot('bob', 1))],
    }));
    const aliceSkew1 = await appendPatch(skewRepo, new Patch({
      writer: 'alice',
      lamport: 11,
      context: { bob: 1 },
      ops: [new NodeAdd('task:skew-1', new Dot('alice', 1))],
      observedFrontier: observedFrom(skewRepo.lane, [bobHigh]),
    }));
    await appendPatch(skewRepo, new Patch({
      writer: 'alice',
      lamport: 12,
      context: { alice: 1, bob: 1 },
      ops: [new NodeAdd('task:skew-2', new Dot('alice', 2))],
    }));
    const zaneRemoveDot2 = await appendPatch(skewRepo, new Patch({
      writer: 'zane',
      lamport: 13,
      context: { alice: 2 },
      ops: [new NodeRemove('task:skew-2', ['alice:2'])],
    }));

    const liveTipsLamportSkew = new Map([
      ['alice', aliceSkew1.sha],
      ['bob', bobHigh.sha],
      ['zane', zaneRemoveDot2.sha],
    ]);
    const hLamportSkew = await skewRepo.recovery.verifyFrontier({ frontier: liveTipsLamportSkew });
    const skewSupport = Support.for(hLamportSkew, liveTipsLamportSkew);

    console.log('SPIKE_1435_EXP14C_PROBES', JSON.stringify({
      probe1Unwitnessed: unwitnessedSupport.obstructionCode,
      probe2DeltaLaunderDecoded: repo.feed.patchesDecoded,
      probe2Status: launderSupport.causalClosure,
      probe3OmittedGaps: omitSupport.causalGaps,
      probe4AliceCoveredLamport: hLamportSkew.frontier.position('alice')?.lamport,
      probe4AliceMintedMaxDot: hLamportSkew.causalClosure.mintedMaxDots.get('alice'),
      probe4Gaps: skewSupport.causalGaps,
    }));

    expect(hLamportSkew.frontier.position('alice')?.lamport).toBe(11);
    expect(hLamportSkew.causalClosure.mintedMaxDots.get('alice')).toBe(1);
    expect(skewSupport.causalClosure).toBe('torn-causal-gap');
    expect(skewSupport.obstructionCode).toBe(E_DERIVATION_CAUSAL_GAP);
    expect(skewSupport.causalGaps).toEqual([{
      patchSha: zaneRemoveDot2.sha,
      patchWriter: 'zane',
      writer: 'alice',
      dimension: 'dot',
      required: 2,
      covered: 1,
    }]);
    expect(skewSupport.supportsCurrentRead).toBe(false);
    expect(skewSupport.supportsHistoricalReadAt(hLamportSkew.frontier)).toBe(false);
  }, CASE_TIMEOUT_MS);
});
