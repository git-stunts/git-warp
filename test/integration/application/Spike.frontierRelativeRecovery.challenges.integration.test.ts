import { execFileSync } from 'node:child_process';
import { afterEach, assert, describe, expect, it } from 'vitest';
import BudgetExhaustedObservationReceipt from '../../../src/domain/api/BudgetExhaustedObservationReceipt.ts';
import CompletedObservationReceipt from '../../../src/domain/api/CompletedObservationReceipt.ts';
import EntityInventoryQuestion from '../../../src/domain/api/EntityInventoryQuestion.ts';
import NodePropertyQuestion from '../../../src/domain/api/NodePropertyQuestion.ts';
import NodeQuestion from '../../../src/domain/api/NodeQuestion.ts';
import ObserverIdentity from '../../../src/domain/api/ObserverIdentity.ts';
import type OpticQuestion from '../../../src/domain/api/OpticQuestion.ts';
import Purpose from '../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../src/domain/api/ReadBudget.ts';
import { GitStorage, WarpAddress } from '../../../index.ts';
import WarpReadGrant from '../../../src/domain/api/WarpReadGrant.ts';
import type WarpReadRequest from '../../../src/domain/api/WarpReadRequest.ts';
import type WarpWriteRequest from '../../../src/domain/api/WarpWriteRequest.ts';
import WarpWriteGrant from '../../../src/domain/api/WarpWriteGrant.ts';
import { composeWarpWrites } from '../../../src/application/WarpWriteComposition.ts';
import PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import ConeObstructedError from '../../../src/domain/errors/ConeObstructedError.ts';
import ConeBasis from '../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeOwnedReferenceMark from '../../../src/domain/services/cone/ConeOwnedReferenceMark.ts';
import ConePluralityReader from '../../../src/domain/services/cone/ConePluralityReader.ts';
import ConeRecoveryObstruction from '../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import { auditCausalClosure } from '../../../src/domain/services/cone/recovery/CausalCutAudit.ts';
import {
  E_DERIVATION_ROOT_DIVERGENCE,
  Support,
} from '../../../src/domain/services/cone/recovery/DerivationSupportAssessment.ts';
import FrontierRelativeRecoverySpike, {
  DEFAULT_DERIVATION_LAW,
  LEGACY_UNVERIFIED_ADMISSION_LAW,
} from '../../../src/domain/services/cone/recovery/FrontierRelativeRecoverySpike.ts';
import {
  E_RECOVERY_BUDGET_EXHAUSTED,
  RecoveryBudgetError,
  RecoveryBudgetTracker,
} from '../../../src/domain/services/cone/recovery/RecoveryBudget.ts';
import VerifiedDerivationHologram from '../../../src/domain/services/cone/recovery/VerifiedDerivationHologram.ts';
import ObservationCoordinate from '../../../src/domain/services/custody/ObservationCoordinate.ts';
import ResolvedObservation from '../../../src/domain/services/custody/ResolvedObservation.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../../src/domain/services/state/DerivedBasisAdmissionEpoch.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import { textDecode } from '../../../src/domain/utils/bytes.ts';
import type { EventId } from '../../../src/domain/utils/EventId.ts';
import { LOCAL_REF_PREFIX } from '../../../src/domain/utils/LocalRefLayout.ts';
import { buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import ConePatchFeedPort from '../../../src/ports/ConePatchFeedPort.ts';
import WarpAccessPort from '../../../src/ports/WarpAccessPort.ts';
import { overrideWarpComposition } from '../../../testing.ts';
import {
  appendPatch,
  createSpikeRepo,
  disposeSpikeRepos,
  entityAdmissionPatch,
  observedFrom,
  type SpikeRepository,
} from '../../helpers/FrontierRelativeRecoveryFixture.ts';

const CASE_TIMEOUT_MS = 180_000;
const FIXED_CLOCK = 1_000_000;

class FixedBudgetAccess extends WarpAccessPort {
  readonly #budget: ReadBudget;

  constructor(budget: ReadBudget) {
    super();
    this.#budget = budget;
  }

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant> {
    return Promise.resolve(new WarpReadGrant({
      authority: `spike:${request.observer.toString()}`,
      budget: request.budget ?? this.#budget,
    }));
  }

  override authorizeWrite(request: WarpWriteRequest): Promise<WarpWriteGrant> {
    return Promise.resolve(new WarpWriteGrant({
      authority: `spike:${request.writer}`,
      budget: { records: 1024, bytes: 1024 * 1024, work: 50_000 },
    }));
  }
}

/** Transfers only Git objects reachable from `oids` from `sourceDir` into `targetDir` via pack/unpack. */
function copyReachableGitObjects(sourceDir: string, targetDir: string, oids: readonly string[]): void {
  const listed = execFileSync('git', ['rev-list', '--objects', ...oids], {
    cwd: sourceDir,
    encoding: 'utf8',
  });
  const pack = execFileSync('git', ['pack-objects', '--stdout', '--quiet'], {
    cwd: sourceDir,
    input: listed,
  });
  execFileSync('git', ['unpack-objects', '-q'], {
    cwd: targetDir,
    input: pack,
  });
}

/** Seeds the 21-writer (w00..w20) partial-retirement history with no extra base writer. */
async function seedTwentyOneWriters(repo: SpikeRepository): Promise<{
  readonly writes20: readonly PatchEntry[];
  readonly w20: PatchEntry;
  readonly f20: ReadonlyMap<string, string>;
  readonly f17: ReadonlyMap<string, string>;
  readonly f21: ReadonlyMap<string, string>;
}> {
  const writes20: PatchEntry[] = [];
  for (let index = 0; index < 20; index += 1) {
    const writer = `w${String(index).padStart(2, '0')}`;
    const value = `val-${String(index).padStart(2, '0')}`;
    const patch = index === 0
      ? entityAdmissionPatch({ writer, lamport: 2, dotCounter: 1, subject: 'task:hot', properties: { status: value } })
      : new Patch({
        writer,
        lamport: 2,
        context: {},
        ops: [
          new NodeAdd('task:hot', new Dot(writer, 1)),
          new NodePropSet('task:hot', 'status', value),
        ],
        observedFrontier: observedFrom(repo.lane, []),
      });
    writes20.push(await appendPatch(repo, patch));
  }
  const f20 = new Map(writes20.map((entry) => [entry.patch.writer, entry.sha]));
  const top16 = writes20.slice(4);
  const w20 = await appendPatch(repo, new Patch({
    writer: 'w20',
    lamport: 10,
    context: {},
    ops: [new NodePropSet('task:hot', 'status', 'val-20-retires-top16')],
    observedFrontier: observedFrom(repo.lane, top16),
  }));
  const f17 = new Map<string, string>([
    ...top16.map((entry): readonly [string, string] => [entry.patch.writer, entry.sha]),
    ['w20', w20.sha],
  ]);
  const f21 = new Map<string, string>([...f20, ['w20', w20.sha]]);
  return { writes20, w20, f20, f17, f21 };
}

/** Feed wrapper that returns a valid-shaped patch omitting the expected register write to test `'inconsistent'`. */
class TamperedPatchAtFeed extends ConePatchFeedPort {
  readonly #inner: ConePatchFeedPort;
  readonly #tamperWriter: string;

  constructor(inner: ConePatchFeedPort, tamperWriter: string) {
    super();
    this.#inner = inner;
    this.#tamperWriter = tamperWriter;
  }

  override writerTips(lane: string) { return this.#inner.writerTips(lane); }
  override patchesAfter(lane: string, writerId: string, range: { readonly fromSha: string | null; readonly toSha: string }) {
    return this.#inner.patchesAfter(lane, writerId, range);
  }

  override async patchAt(lane: string, event: EventId): Promise<PatchEntry | ConeRecoveryObstruction> {
    if (event.writerId === this.#tamperWriter) {
      return new PatchEntry({
        sha: event.patchSha,
        patch: new Patch({
          writer: event.writerId,
          lamport: event.lamport,
          context: {},
          ops: [new NodePropSet('task:hot', 'other-key', 'tampered')],
        }),
      });
    }
    return await this.#inner.patchAt(lane, event);
  }
}

async function runBudgetedScheduleA(
  repo: SpikeRepository,
  frontiers: { readonly f20: ReadonlyMap<string, string>; readonly f21: ReadonlyMap<string, string> },
  limits: { readonly maxResurrectionReads?: number; readonly maxTotalPatchReads?: number },
): Promise<{ readonly ok: boolean; readonly root?: string; readonly code?: string; readonly total?: number; readonly res?: number }> {
  const tracker = new RecoveryBudgetTracker();
  try {
    const h20 = await repo.recovery.verifyFrontier({ frontier: frontiers.f20, budget: { ...limits, tracker } });
    const h21 = await repo.recovery.extendCoverage(h20, frontiers.f21, { budget: { ...limits, tracker } });
    const usage = tracker.snapshot();
    return { ok: true, root: h21.root.revision(), total: usage.totalPatchReads, res: usage.resurrectionReads };
  } catch (error) {
    if (error instanceof RecoveryBudgetError) {
      return { ok: false, code: error.code, total: error.usage.totalPatchReads, res: error.usage.resurrectionReads };
    }
    throw error;
  }
}

async function runBudgetedScheduleB(
  repo: SpikeRepository,
  frontiers: { readonly f17: ReadonlyMap<string, string>; readonly f21: ReadonlyMap<string, string> },
  limits: { readonly maxResurrectionReads?: number; readonly maxTotalPatchReads?: number },
): Promise<{ readonly ok: boolean; readonly root?: string; readonly code?: string; readonly total?: number; readonly res?: number }> {
  const tracker = new RecoveryBudgetTracker();
  try {
    const h17 = await repo.recovery.verifyFrontier({ frontier: frontiers.f17, budget: { ...limits, tracker } });
    const h21 = await repo.recovery.extendCoverage(h17, frontiers.f21, { budget: { ...limits, tracker } });
    const usage = tracker.snapshot();
    return { ok: true, root: h21.root.revision(), total: usage.totalPatchReads, res: usage.resurrectionReads };
  } catch (error) {
    if (error instanceof RecoveryBudgetError) {
      return { ok: false, code: error.code, total: error.usage.totalPatchReads, res: error.usage.resurrectionReads };
    }
    throw error;
  }
}

async function runBudgetedScratch(
  repo: SpikeRepository,
  f21: ReadonlyMap<string, string>,
  limits: { readonly maxResurrectionReads?: number; readonly maxTotalPatchReads?: number },
): Promise<{ readonly ok: boolean; readonly root?: string; readonly code?: string; readonly total?: number; readonly res?: number }> {
  const tracker = new RecoveryBudgetTracker();
  try {
    const h21 = await repo.recovery.verifyFrontier({ frontier: f21, budget: { ...limits, tracker } });
    const usage = tracker.snapshot();
    return { ok: true, root: h21.root.revision(), total: usage.totalPatchReads, res: usage.resurrectionReads };
  } catch (error) {
    if (error instanceof RecoveryBudgetError) {
      return { ok: false, code: error.code, total: error.usage.totalPatchReads, res: error.usage.resurrectionReads };
    }
    throw error;
  }
}

async function runRetainedRead(
  repo: SpikeRepository,
  question: OpticQuestion,
  budget: ReadBudget,
): Promise<{
  readonly receiptClass: string;
  readonly status: string;
  readonly records: number;
  readonly bytes: number;
  readonly answers: readonly unknown[];
  readonly coordinate: string | null;
  readonly core: string | null;
}> {
  const access = new FixedBudgetAccess(budget);
  overrideWarpComposition(access, { clock: () => FIXED_CLOCK });
  const writes = await composeWarpWrites({
    address: WarpAddress.of(GitStorage.at(repo.directory), repo.lane),
    access,
    logger: undefined,
  });
  try {
    const observation = await writes.reads.read({
      observer: ObserverIdentity.of('person', 'spike-reader'),
      purpose: Purpose.of('spike', 'budget-sweep', 1),
      budget,
      retention: 'coordinate',
      question,
    });
    const answers = await Array.fromAsync(observation);
    const receipt = await observation.receipt;
    let coordinate: string | null = null;
    let core: string | null = null;
    if (receipt instanceof CompletedObservationReceipt && receipt.coordinate !== null) {
      coordinate = receipt.coordinate.toString();
      const parsed = ObservationCoordinate.parse(coordinate);
      assert(parsed !== null, 'Expected valid ObservationCoordinate');
      const resolved = await (await writes.openCustody()).resolve(parsed);
      assert(resolved instanceof ResolvedObservation, 'Expected ResolvedObservation');
      core = textDecode(resolved.core());
    }
    return {
      receiptClass: receipt.constructor.name,
      status: receipt.status,
      records: receipt.records,
      bytes: receipt.bytes,
      answers,
      coordinate,
      core,
    };
  } finally {
    await writes.close();
  }
}

describe('Spike #1435 Phase 2 Challenges (Experiments 10-13)', () => {
  afterEach(disposeSpikeRepos);

  it('Exp 10a: post-enumeration Dave registration linearizes read at T_0 and flags sample-stale at T_2', async () => {
    const repo = await createSpikeRepo();
    const alice1 = await appendPatch(repo, entityAdmissionPatch({
      writer: 'alice', lamport: 1, dotCounter: 1, subject: 'task:api', properties: { status: 'todo' },
    }));
    const bob1 = await appendPatch(repo, entityAdmissionPatch({
      writer: 'bob', lamport: 1, dotCounter: 1, subject: 'task:docs', properties: { status: 'open' },
    }));
    const liveTips0 = await repo.feed.writerTips(repo.lane);
    const h0 = await repo.recovery.verifyFrontier({ frontier: liveTips0 });
    await repo.store.publishBasis(ConeBasisHead.forLane(repo.lane), h0.basis, null);

    // T_0: start retained ConeReadExecutor observation over H_0 before Dave exists.
    const budget = ReadBudget.of({ records: 64, bytes: 8192, work: 64 });
    const access = new FixedBudgetAccess(budget);
    overrideWarpComposition(access, { clock: () => FIXED_CLOCK });
    const writes = await composeWarpWrites({
      address: WarpAddress.of(GitStorage.at(repo.directory), repo.lane),
      access,
      logger: undefined,
    });
    try {
      const observation = await writes.reads.read({
        observer: ObserverIdentity.of('person', 'reader'),
        purpose: Purpose.of('spike', 'linearize', 1),
        budget,
        retention: 'coordinate',
        question: new NodeQuestion('task:dave'),
      });

      // T_1: strictly after liveTips_0 and read start, strictly before answer delivery & Support.for().
      await appendPatch(repo, entityAdmissionPatch({
        writer: 'dave', lamport: 2, dotCounter: 1, subject: 'task:dave', properties: { status: 'arrived-at-t1' },
      }));

      // T_2: deliver answer, settle retained Coordinate, and re-enumerate live tips.
      const readings = await Array.fromAsync(observation);
      const receipt = await observation.receipt;
      const liveTips1 = await repo.feed.writerTips(repo.lane);

      expect(readings).toHaveLength(1);
      expect(readings[0]).toMatchObject({ subject: 'task:dave', key: null, present: false, value: null });
      assert(receipt instanceof CompletedObservationReceipt, 'Expected CompletedObservationReceipt');
      assert(receipt.coordinate !== null, 'Expected retained Coordinate');
      const parsed = ObservationCoordinate.parse(receipt.coordinate.toString());
      assert(parsed !== null, 'Coordinate must parse');
      const resolved = await (await writes.openCustody()).resolve(parsed);
      assert(resolved instanceof ResolvedObservation, 'Coordinate must resolve');
      expect(resolved.preparation.bindings.basis).toBe(h0.revision);

      // F_0 was causally closed at T_0 (linearizes at T_0), yet stale by delivery time T_2.
      expect(auditCausalClosure([alice1, bob1], h0.frontier)).toMatchObject({ status: 'closed', gaps: [] });
      const supportAtDelivery = Support.for(h0, liveTips0, { liveTipsAfter: liveTips1 });
      expect(supportAtDelivery.completeness).toBe('complete');
      expect(supportAtDelivery.currency).toBe('sample-stale');
      expect(supportAtDelivery.supportsCurrentRead).toBe(false);
      expect(supportAtDelivery.supportsHistoricalReadAt(h0.frontier)).toBe(true);
    } finally {
      await writes.close();
    }
  }, CASE_TIMEOUT_MS);

  it('Exp 10b: torn multi-ref cut straddling causally dependent writes linearizes nowhere and is detected by auditCausalClosure', async () => {
    const repo = await createSpikeRepo();
    const alice1 = await appendPatch(repo, entityAdmissionPatch({
      writer: 'alice', lamport: 1, dotCounter: 1, subject: 'task:dep', properties: { phase: 'init' },
    }));
    const bob1 = await appendPatch(repo, entityAdmissionPatch({
      writer: 'bob', lamport: 1, dotCounter: 1, subject: 'task:bob', properties: { phase: 'ok' },
    }));
    const f0 = new Map([['alice', alice1.sha], ['bob', bob1.sha]]);
    const h0 = await repo.recovery.verifyFrontier({ frontier: f0 });

    // Non-atomic ref listing already read alice=A_1; now alice commits A_2 and zane causally observes A_2.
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

    // Torn cut observes zane's effect without alice's causal prerequisite A_2 (a state that existed at NO instant).
    expect((await repo.reader.node(hTorn.root, 'task:zane')).isAlive()).toBe(true);
    expect((await repo.reader.node(hTorn.root, 'task:child')).isAlive()).toBe(false);
    expect((await repo.reader.neighbourhood(hTorn.root, 'task:dep')).getNodeProps('task:dep')).toEqual({ phase: 'init' });

    const tornAudit = auditCausalClosure([alice1, bob1, zane1], hTorn.frontier);
    expect(tornAudit.status).toBe('torn-causal-gap');
    expect(tornAudit.gaps).toEqual([
      { patchSha: zane1.sha, patchWriter: 'zane', writer: 'alice', dimension: 'dot', required: 2, covered: 1 },
      { patchSha: zane1.sha, patchWriter: 'zane', writer: 'alice', dimension: 'lamport', required: 2, covered: 1 },
    ]);

    // Extending to the causally closed cut restores closure and makes task:child live.
    const liveTipsClosed = new Map([['alice', alice2.sha], ['bob', bob1.sha], ['zane', zane1.sha]]);
    const hClosed = await repo.recovery.extendCoverage(hTorn, liveTipsClosed);
    expect(auditCausalClosure([alice1, alice2, bob1, zane1], hClosed.frontier)).toMatchObject({ status: 'closed', gaps: [] });
    expect((await repo.reader.node(hClosed.root, 'task:child')).isAlive()).toBe(true);
    expect((await repo.reader.neighbourhood(hClosed.root, 'task:dep')).getNodeProps('task:dep')).toEqual({ phase: 'ready' });
  }, CASE_TIMEOUT_MS);

  it('Exp 11a & 11b: budget non-confluence during derivation vs exact ReadBudget confluence post-derivation', async () => {
    const repo = await createSpikeRepo();
    const { f20, f17, f21 } = await seedTwentyOneWriters(repo);

    // 11a.1: Sweep maxResurrectionReads in [3, 4, 5].
    const resSweep = {
      at3: {
        A: await runBudgetedScheduleA(repo, { f20, f21 }, { maxResurrectionReads: 3 }),
        B: await runBudgetedScheduleB(repo, { f17, f21 }, { maxResurrectionReads: 3 }),
        scratch: await runBudgetedScratch(repo, f21, { maxResurrectionReads: 3 }),
      },
      at4: {
        A: await runBudgetedScheduleA(repo, { f20, f21 }, { maxResurrectionReads: 4 }),
        B: await runBudgetedScheduleB(repo, { f17, f21 }, { maxResurrectionReads: 4 }),
        scratch: await runBudgetedScratch(repo, f21, { maxResurrectionReads: 4 }),
      },
      at5: {
        A: await runBudgetedScheduleA(repo, { f20, f21 }, { maxResurrectionReads: 5 }),
        B: await runBudgetedScheduleB(repo, { f17, f21 }, { maxResurrectionReads: 5 }),
        scratch: await runBudgetedScratch(repo, f21, { maxResurrectionReads: 5 }),
      },
    };
    expect(resSweep.at3.B.ok).toBe(true);
    expect(resSweep.at3.A).toMatchObject({ ok: false, code: E_RECOVERY_BUDGET_EXHAUSTED, res: 4 });
    expect(resSweep.at3.scratch).toMatchObject({ ok: false, code: E_RECOVERY_BUDGET_EXHAUSTED, res: 4 });
    expect(resSweep.at4.A.ok).toBe(true);
    expect(resSweep.at4.B.ok).toBe(true);
    expect(resSweep.at4.scratch.ok).toBe(true);
    expect(resSweep.at4.A.root).toBe(resSweep.at4.B.root);
    expect(resSweep.at4.A.root).toBe(resSweep.at4.scratch.root);

    // 11a.2: Sweep cumulative maxTotalPatchReads in [20, 21, 24, 25, 26].
    const totalSweep: Record<string, { readonly A: boolean; readonly B: boolean; readonly scratch: boolean }> = {};
    for (const limit of [20, 21, 24, 25, 26]) {
      const a = await runBudgetedScheduleA(repo, { f20, f21 }, { maxTotalPatchReads: limit });
      const b = await runBudgetedScheduleB(repo, { f17, f21 }, { maxTotalPatchReads: limit });
      const s = await runBudgetedScratch(repo, f21, { maxTotalPatchReads: limit });
      totalSweep[String(limit)] = { A: a.ok, B: b.ok, scratch: s.ok };
    }
    expect(totalSweep['20']).toEqual({ A: false, B: false, scratch: false });
    expect(totalSweep['21']).toEqual({ A: false, B: true, scratch: false });
    expect(totalSweep['24']).toEqual({ A: false, B: true, scratch: false });
    expect(totalSweep['25']).toEqual({ A: true, B: true, scratch: true });
    expect(totalSweep['26']).toEqual({ A: true, B: true, scratch: true });

    // 11a.3: Incremental-step sweep in [3, 4, 5, 6] verifying H_20 stays intact and h21ARef stays unpublished on obstruction.
    const h20Ref = `${LOCAL_REF_PREFIX}/${repo.lane}/derivations/exp11-h20`;
    const h21ARef = `${LOCAL_REF_PREFIX}/${repo.lane}/derivations/exp11-h21-a`;
    const h20 = await repo.recovery.verifyFrontier({ frontier: f20, derivationRef: h20Ref });
    const h17 = await repo.recovery.verifyFrontier({ frontier: f17 });

    await expect(
      repo.recovery.extendCoverage(h20, f21, { derivationRef: h21ARef, budget: { maxTotalPatchReads: 3 } }),
    ).rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    await expect(
      repo.recovery.extendCoverage(h17, f21, { budget: { maxTotalPatchReads: 3 } }),
    ).rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });

    await expect(
      repo.recovery.extendCoverage(h20, f21, { derivationRef: h21ARef, budget: { maxTotalPatchReads: 4 } }),
    ).rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    expect(await repo.history.readRef(h21ARef)).toBeNull();
    expect(await repo.history.readRef(h20Ref)).toBe(h20.revision);

    const h21BStep4 = await repo.recovery.extendCoverage(h17, f21, { budget: { maxTotalPatchReads: 4 } });
    const h21AStep5 = await repo.recovery.extendCoverage(h20, f21, { derivationRef: h21ARef, budget: { maxTotalPatchReads: 5 } });
    const h21Scratch = await repo.recovery.verifyFrontier({ frontier: f21 });
    expect(h21AStep5.root.revision()).toBe(h21BStep4.root.revision());
    expect(h21AStep5.root.revision()).toBe(h21Scratch.root.revision());
    expect(await repo.history.readRef(h21ARef)).toBe(h21AStep5.revision);

    // 11b: Post-derivation ConeReadExecutor ReadBudget sweep across 3 isolated repos holding settled H_21_A, H_21_B, scratch21.
    const repoA = await createSpikeRepo();
    const repoB = await createSpikeRepo();
    const repoS = await createSpikeRepo();
    const sA = await seedTwentyOneWriters(repoA);
    const sB = await seedTwentyOneWriters(repoB);
    const sS = await seedTwentyOneWriters(repoS);
    const basisA = (await repoA.recovery.extendCoverage(await repoA.recovery.verifyFrontier({ frontier: sA.f20 }), sA.f21)).basis;
    const basisB = (await repoB.recovery.extendCoverage(await repoB.recovery.verifyFrontier({ frontier: sB.f17 }), sB.f21)).basis;
    const basisS = (await repoS.recovery.verifyFrontier({ frontier: sS.f21 })).basis;
    await repoA.store.publishBasis(ConeBasisHead.forLane(repoA.lane), basisA, null);
    await repoB.store.publishBasis(ConeBasisHead.forLane(repoB.lane), basisB, null);
    await repoS.store.publishBasis(ConeBasisHead.forLane(repoS.lane), basisS, null);

    const generous = ReadBudget.of({ records: 64, bytes: 16_384, work: 64 });
    const propQ = new NodePropertyQuestion('task:hot', 'status');
    const propA = await runRetainedRead(repoA, propQ, generous);
    const propB = await runRetainedRead(repoB, propQ, generous);
    const propS = await runRetainedRead(repoS, propQ, generous);
    expect(propA.status).toBe('completed');
    expect({ status: propB.status, records: propB.records, bytes: propB.bytes, answers: propB.answers }).toEqual(
      { status: propA.status, records: propA.records, bytes: propA.bytes, answers: propA.answers },
    );
    expect({ status: propS.status, records: propS.records, bytes: propS.bytes, answers: propS.answers }).toEqual(
      { status: propA.status, records: propA.records, bytes: propA.bytes, answers: propA.answers },
    );

    const invQ = new EntityInventoryQuestion();
    const invA = await runRetainedRead(repoA, invQ, generous);
    const invB = await runRetainedRead(repoB, invQ, generous);
    const invS = await runRetainedRead(repoS, invQ, generous);
    expect(invA.status).toBe('completed');
    expect(invA.records).toBeGreaterThan(1);
    expect({ status: invB.status, records: invB.records, bytes: invB.bytes }).toEqual(
      { status: invA.status, records: invA.records, bytes: invA.bytes },
    );
    expect({ status: invS.status, records: invS.records, bytes: invS.bytes }).toEqual(
      { status: invA.status, records: invA.records, bytes: invA.bytes },
    );

    // Property read byte-boundary sweep (B-1, B, B+1) plus inventory records/bytes/work sweep (R-1, B-1, W-1, exact, +1).
    const propBExact = propA.bytes;
    const invRExact = invA.records;
    const invBExact = invA.bytes;
    const sweepCases: ReadonlyArray<{ readonly q: OpticQuestion; readonly budget: ReadBudget; readonly expectClass: string }> = [
      { q: propQ, budget: ReadBudget.of({ records: 1, bytes: propBExact - 1, work: 1 }), expectClass: BudgetExhaustedObservationReceipt.name },
      { q: propQ, budget: ReadBudget.of({ records: 1, bytes: propBExact, work: 1 }), expectClass: CompletedObservationReceipt.name },
      { q: propQ, budget: ReadBudget.of({ records: 1, bytes: propBExact + 1, work: 1 }), expectClass: CompletedObservationReceipt.name },
      { q: invQ, budget: ReadBudget.of({ records: invRExact - 1, bytes: invBExact + 1024, work: invRExact + 10 }), expectClass: BudgetExhaustedObservationReceipt.name },
      { q: invQ, budget: ReadBudget.of({ records: invRExact + 10, bytes: invBExact - 1, work: invRExact + 10 }), expectClass: BudgetExhaustedObservationReceipt.name },
      { q: invQ, budget: ReadBudget.of({ records: invRExact + 10, bytes: invBExact + 1024, work: invRExact - 1 }), expectClass: BudgetExhaustedObservationReceipt.name },
      { q: invQ, budget: ReadBudget.of({ records: invRExact, bytes: invBExact, work: invRExact }), expectClass: CompletedObservationReceipt.name },
      { q: invQ, budget: ReadBudget.of({ records: invRExact + 1, bytes: invBExact + 1, work: invRExact + 1 }), expectClass: CompletedObservationReceipt.name },
    ];
    for (const testCase of sweepCases) {
      const rA = await runRetainedRead(repoA, testCase.q, testCase.budget);
      const rB = await runRetainedRead(repoB, testCase.q, testCase.budget);
      const rS = await runRetainedRead(repoS, testCase.q, testCase.budget);
      expect(rA.receiptClass).toBe(testCase.expectClass);
      expect(rB.receiptClass).toBe(rA.receiptClass);
      expect(rS.receiptClass).toBe(rA.receiptClass);
      expect({ status: rB.status, records: rB.records, bytes: rB.bytes }).toEqual({ status: rA.status, records: rA.records, bytes: rA.bytes });
      expect({ status: rS.status, records: rS.records, bytes: rS.bytes }).toEqual({ status: rA.status, records: rA.records, bytes: rA.bytes });
      expect(rA.coordinate !== null).toBe(testCase.expectClass === CompletedObservationReceipt.name);
      expect(rB.coordinate !== null).toBe(rA.coordinate !== null);
      expect(rS.coordinate !== null).toBe(rA.coordinate !== null);
    }

    console.log('SPIKE_1435_EXP11_BUDGETS', JSON.stringify({
      rootOid: h21Scratch.root.revision(),
      resSweep: { at3: { A: resSweep.at3.A.ok, B: resSweep.at3.B.ok, S: resSweep.at3.scratch.ok }, at4: { A: resSweep.at4.A.ok, B: resSweep.at4.B.ok, S: resSweep.at4.scratch.ok } },
      totalSweep,
      exactPropReadCost: { records: propA.records, bytes: propBExact, work: propA.records },
      exactInventoryReadCost: { records: invRExact, bytes: invBExact, work: invRExact },
    }));
  }, CASE_TIMEOUT_MS);

  it('Exp 12: missing or tampered historical resurrection patches obstruct fail-closed without truncation or fabrication', async () => {
    const srcRepo = await createSpikeRepo();
    const { writes20, w20, f20, f21 } = await seedTwentyOneWriters(srcRepo);
    const h20Src = await srcRepo.recovery.verifyFrontier({ frontier: f20 });

    // 12a: Real Git sparse repo holding H_20 basis/records trie + w20 commit/blobs, omitting w00..w03 objects.
    const sparseRepo = await createSpikeRepo();
    copyReachableGitObjects(srcRepo.directory, sparseRepo.directory, [h20Src.revision, w20.sha]);
    await sparseRepo.history.compareAndSwapRef(buildWriterRef(sparseRepo.lane, 'w20'), w20.sha, null);
    const h20Ref = `${LOCAL_REF_PREFIX}/${sparseRepo.lane}/derivations/exp12-h20`;
    const h21Ref = `${LOCAL_REF_PREFIX}/${sparseRepo.lane}/derivations/exp12-h21`;
    await sparseRepo.history.compareAndSwapRef(h20Ref, h20Src.revision, null);
    const h20Sparse = new VerifiedDerivationHologram({
      lane: sparseRepo.lane,
      stored: await sparseRepo.store.readBasisAt(ConeBasisHead.forLane(sparseRepo.lane), h20Src.revision),
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: DEFAULT_DERIVATION_LAW,
      causalClosure: h20Src.causalClosure,
      dotMembership: h20Src.dotMembership,
      predecessorRevision: null,
      derivationRef: h20Ref,
      patchesValidated: 20,
    });

    let errAllMissing: unknown = null;
    try {
      await sparseRepo.recovery.extendCoverage(h20Sparse, f21, { derivationRef: h21Ref });
    } catch (error) {
      errAllMissing = error;
    }
    assert(errAllMissing instanceof ConeObstructedError, 'Expected ConeObstructedError when w00..w03 are absent');
    assert(errAllMissing.obstruction instanceof ConeRecoveryObstruction, 'Expected ConeRecoveryObstruction');
    expect(errAllMissing.obstruction.reason).toBe('unavailable');
    expect(errAllMissing.obstruction.event.writerId).toBe('w03');
    expect(await sparseRepo.history.readRef(h21Ref)).toBeNull();
    expect(await sparseRepo.history.readRef(h20Ref)).toBe(h20Sparse.revision);

    // H_20 remains completely readable with intact winner, 15 siblings, and overflow=4.
    const h20Node = await sparseRepo.reader.node(h20Sparse.root, 'task:hot');
    const h20Plurality = ConePluralityReader.register(h20Node, 'status');
    expect(h20Plurality?.winner).toMatchObject({ writer: 'w19', value: 'val-19' });
    expect(h20Plurality?.siblings).toHaveLength(15);
    expect(h20Plurality?.overflow).toBe(4);

    // 12b: Partial availability — pack w02 and w03 into partialRepo while omitting w00..w01.
    const partialRepo = await createSpikeRepo();
    const w02Sha = writes20[2]?.sha;
    const w03Sha = writes20[3]?.sha;
    assert(w02Sha !== undefined && w03Sha !== undefined, 'Expected w02 and w03 SHAs');
    copyReachableGitObjects(srcRepo.directory, partialRepo.directory, [h20Src.revision, w20.sha, w02Sha, w03Sha]);
    await partialRepo.history.compareAndSwapRef(buildWriterRef(partialRepo.lane, 'w20'), w20.sha, null);
    const h20Partial = new VerifiedDerivationHologram({
      lane: partialRepo.lane,
      stored: await partialRepo.store.readBasisAt(ConeBasisHead.forLane(partialRepo.lane), h20Src.revision),
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: DEFAULT_DERIVATION_LAW,
      causalClosure: h20Src.causalClosure,
      dotMembership: h20Src.dotMembership,
      predecessorRevision: null,
      derivationRef: null,
      patchesValidated: 20,
    });
    let errPartial: unknown = null;
    try {
      await partialRepo.recovery.extendCoverage(h20Partial, f21, { derivationRef: h21Ref });
    } catch (error) {
      errPartial = error;
    }
    assert(errPartial instanceof ConeObstructedError, 'Expected ConeObstructedError when w00..w01 are absent');
    assert(errPartial.obstruction instanceof ConeRecoveryObstruction, 'Expected ConeRecoveryObstruction');
    expect(errPartial.obstruction.reason).toBe('unavailable');
    expect(errPartial.obstruction.event.writerId).toBe('w01');
    expect(await partialRepo.history.readRef(h21Ref)).toBeNull();

    // 12c: Tampered resurrection payload -> 'inconsistent' obstruction.
    const tamperedRecovery = new FrontierRelativeRecoverySpike({
      lane: srcRepo.lane,
      store: srcRepo.store,
      feed: new TamperedPatchAtFeed(srcRepo.feed, 'w03'),
    });
    let errTampered: unknown = null;
    try {
      await tamperedRecovery.extendCoverage(h20Src, f21);
    } catch (error) {
      errTampered = error;
    }
    assert(errTampered instanceof ConeObstructedError, 'Expected ConeObstructedError on tampered payload');
    assert(errTampered.obstruction instanceof ConeRecoveryObstruction, 'Expected ConeRecoveryObstruction');
    expect(errTampered.obstruction.reason).toBe('inconsistent');
    expect(errTampered.obstruction.event.writerId).toBe('w03');

    console.log('SPIKE_1435_EXP12_RETENTION', JSON.stringify({
      allMissing: { reason: errAllMissing.obstruction.reason, writer: errAllMissing.obstruction.event.writerId },
      partialMissing: { reason: errPartial.obstruction.reason, writer: errPartial.obstruction.event.writerId },
      tampered: { reason: errTampered.obstruction.reason, writer: errTampered.obstruction.event.writerId },
    }));
  }, CASE_TIMEOUT_MS);

  it('Exp 13: Support.for separates verification, law compatibility, completeness, currency, and root equivocation', async () => {
    const repo = await createSpikeRepo();
    await appendPatch(repo, entityAdmissionPatch({ writer: 'alice', lamport: 1, dotCounter: 1, subject: 'task:a', properties: { v: 1 } }));
    const f0 = await repo.feed.writerTips(repo.lane);
    const hCurrent = await repo.recovery.verifyFrontier({ frontier: f0, admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH });
    const hCustomVerified = await repo.recovery.verifyFrontier({
      frontier: f0,
      admissionLaw: 'custom-verified/1',
      verificationStatus: 'verified',
    });
    const hLegacy = await repo.recovery.verifyFrontier({
      frontier: f0,
      admissionLaw: LEGACY_UNVERIFIED_ADMISSION_LAW,
      verificationStatus: 'unverified',
    });

    // 13a: 4-way (historicalVerification x lawCompatibility) matrix.
    const verifiedCompatible = Support.for(hCurrent, f0, { requiredLaw: DERIVED_BASIS_ADMISSION_EPOCH });
    expect(verifiedCompatible.historicalVerification).toBe('verified');
    expect(verifiedCompatible.lawCompatibility).toBe('compatible');
    expect(verifiedCompatible.supportsHistoricalReadAt(hCurrent.frontier)).toBe(true);
    expect(verifiedCompatible.supportsCurrentRead).toBe(true);

    const verifiedIncompatibleAdmission = Support.for(hCustomVerified, f0, { requiredLaw: DERIVED_BASIS_ADMISSION_EPOCH });
    expect(verifiedIncompatibleAdmission.historicalVerification).toBe('verified');
    expect(verifiedIncompatibleAdmission.lawCompatibility).toBe('incompatible-admission-law');
    expect(verifiedIncompatibleAdmission.lawMatch).toBe(false);
    expect(verifiedIncompatibleAdmission.supportsHistoricalReadAt(hCustomVerified.frontier)).toBe(false);
    expect(Support.for(hCustomVerified, f0, { requiredLaw: 'custom-verified/1' }).supportsHistoricalReadAt(hCustomVerified.frontier)).toBe(true);

    const verifiedIncompatibleDerivation = Support.for(hCurrent, f0, {
      requiredLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      requiredDerivationLaw: 'cone-record-trie/8',
    });
    expect(verifiedIncompatibleDerivation.historicalVerification).toBe('verified');
    expect(verifiedIncompatibleDerivation.lawCompatibility).toBe('incompatible-derivation-law');
    expect(verifiedIncompatibleDerivation.supportsHistoricalReadAt(hCurrent.frontier)).toBe(false);

    const unverifiedCompatible = Support.for(hLegacy, f0, { requiredLaw: LEGACY_UNVERIFIED_ADMISSION_LAW });
    expect(unverifiedCompatible.historicalVerification).toBe('unverified');
    expect(unverifiedCompatible.lawCompatibility).toBe('compatible');
    expect(unverifiedCompatible.lawMatch).toBe(true);
    expect(unverifiedCompatible.supportsHistoricalReadAt(hLegacy.frontier)).toBe(false);
    expect(unverifiedCompatible.supportsCurrentRead).toBe(false);

    const unverifiedIncompatible = Support.for(hLegacy, f0, { requiredLaw: DERIVED_BASIS_ADMISSION_EPOCH });
    expect(unverifiedIncompatible.historicalVerification).toBe('unverified');
    expect(unverifiedIncompatible.lawCompatibility).toBe('incompatible-admission-law');
    expect(unverifiedIncompatible.supportsHistoricalReadAt(hLegacy.frontier)).toBe(false);

    // 13b: completeness vs currency independence.
    await appendPatch(repo, entityAdmissionPatch({ writer: 'dave', lamport: 2, dotCounter: 1, subject: 'task:dave', properties: { v: 2 } }));
    const f1 = await repo.feed.writerTips(repo.lane);

    const completeHistorical = Support.for(hCurrent, f1, { targetFrontier: hCurrent.frontier });
    expect(completeHistorical.completeness).toBe('complete');
    expect(completeHistorical.currency).toBe('historical');
    expect(completeHistorical.supportsHistoricalReadAt(hCurrent.frontier)).toBe(true);
    expect(completeHistorical.supportsCurrentRead).toBe(false);

    const completeSampleStale = Support.for(hCurrent, f0, { liveTipsAfter: f1 });
    expect(completeSampleStale.completeness).toBe('complete');
    expect(completeSampleStale.currency).toBe('sample-stale');
    expect(completeSampleStale.supportsHistoricalReadAt(hCurrent.frontier)).toBe(true);
    expect(completeSampleStale.supportsCurrentRead).toBe(false);

    const completeUnestablished = Support.for(hCurrent, null, { targetFrontier: hCurrent.frontier });
    expect(completeUnestablished.completeness).toBe('complete');
    expect(completeUnestablished.currency).toBe('unestablished');
    expect(completeUnestablished.supportsHistoricalReadAt(hCurrent.frontier)).toBe(true);
    expect(completeUnestablished.supportsCurrentRead).toBe(false);

    const incompleteHistorical = Support.for(hCurrent, f1);
    expect(incompleteHistorical.completeness).toBe('incomplete-uncovered-writers');
    expect(incompleteHistorical.currency).toBe('historical');

    // 13c: identical law + identical frontier + incompatible root AND incompatible owned-reference mark.
    const hA = await repo.recovery.verifyFrontier({ frontier: f1 });
    const equivocatedRootStored = await repo.store.storeBasis(new ConeBasis(hCurrent.root, hA.frontier, ConeOwnedReferenceMark.NONE));
    const hB = new VerifiedDerivationHologram({
      lane: repo.lane,
      stored: equivocatedRootStored,
      admissionLaw: hA.admissionLaw,
      derivationLaw: hA.derivationLaw,
      verificationStatus: 'verified',
      causalClosure: hA.causalClosure,
      dotMembership: hA.dotMembership,
      predecessorRevision: null,
      derivationRef: null,
      patchesValidated: hA.patchesValidated,
    });
    expect(hA.root.equals(hB.root)).toBe(false);
    const rootEquivocation = Support.for(hA, f1, { compareWith: hB });
    expect(rootEquivocation.lawCompatibility).toBe('compatible');
    expect(rootEquivocation.historicalVerification).toBe('verified');
    expect(rootEquivocation.completeness).toBe('complete');
    expect(rootEquivocation.disagreement).toBe('incompatible-root');
    expect(rootEquivocation.obstructionCode).toBe(E_DERIVATION_ROOT_DIVERGENCE);
    expect(rootEquivocation.supportsCurrentRead).toBe(false);
    expect(rootEquivocation.supportsHistoricalReadAt(hA.frontier)).toBe(false);
    expect(rootEquivocation.blocksAbsenceProof).toBe(true);
    expect(rootEquivocation.blocksEntityScan).toBe(true);

    const equivocatedMarkStored = await repo.store.storeBasis(new ConeBasis(hA.root, hA.frontier, ConeOwnedReferenceMark.HELD));
    const hC = new VerifiedDerivationHologram({
      lane: repo.lane,
      stored: equivocatedMarkStored,
      admissionLaw: hA.admissionLaw,
      derivationLaw: hA.derivationLaw,
      verificationStatus: 'verified',
      causalClosure: hA.causalClosure,
      dotMembership: hA.dotMembership,
      predecessorRevision: null,
      derivationRef: null,
      patchesValidated: hA.patchesValidated,
    });
    const markEquivocation = Support.for(hA, f1, { compareWith: hC });
    expect(markEquivocation.disagreement).toBe('incompatible-root');
    expect(markEquivocation.obstructionCode).toBe(E_DERIVATION_ROOT_DIVERGENCE);
    expect(markEquivocation.supportsHistoricalReadAt(hA.frontier)).toBe(false);
  }, CASE_TIMEOUT_MS);
});
