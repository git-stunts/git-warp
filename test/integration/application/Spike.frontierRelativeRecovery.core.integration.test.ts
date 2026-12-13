import { afterEach, describe, expect, it } from 'vitest';
import FailedObservationReceipt from '../../../src/domain/api/FailedObservationReceipt.ts';
import NodeQuestion from '../../../src/domain/api/NodeQuestion.ts';
import ObserverIdentity from '../../../src/domain/api/ObserverIdentity.ts';
import Purpose from '../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../src/domain/api/ReadBudget.ts';
import WarpReadGrant from '../../../src/domain/api/WarpReadGrant.ts';
import type WarpReadRequest from '../../../src/domain/api/WarpReadRequest.ts';
import PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../src/domain/errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeLaneBasis from '../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeRecoveryObstruction from '../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import ConeWriterPatches from '../../../src/domain/services/cone/ConeWriterPatches.ts';
import {
  E_DERIVATION_INCOMPATIBLE_LAW,
  Support,
} from '../../../src/domain/services/cone/recovery/DerivationSupportAssessment.ts';
import FrontierRelativeRecoverySpike, {
  LEGACY_UNVERIFIED_ADMISSION_LAW,
} from '../../../src/domain/services/cone/recovery/FrontierRelativeRecoverySpike.ts';
import ConeReadExecutor from '../../../src/domain/services/read/ConeReadExecutor.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../../src/domain/services/state/DerivedBasisAdmissionEpoch.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import type { EventId } from '../../../src/domain/utils/EventId.ts';
import { LOCAL_REF_PREFIX } from '../../../src/domain/utils/LocalRefLayout.ts';
import { buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import ConePatchFeedPort from '../../../src/ports/ConePatchFeedPort.ts';
import {
  appendPatch,
  createSpikeRepo,
  disposeSpikeRepos,
  entityAdmissionPatch,
  gitCmd,
  type SpikeRepository,
} from '../../helpers/FrontierRelativeRecoveryFixture.ts';

const CASE_TIMEOUT_MS = 120_000;

/** Feed that returns pre-built PatchEntry arrays directly to test domain-layer admission checks. */
class DirectEntryFeed extends ConePatchFeedPort {
  readonly #entries: ReadonlyMap<string, readonly PatchEntry[]>;

  constructor(entries: ReadonlyMap<string, readonly PatchEntry[]>) {
    super();
    this.#entries = entries;
  }

  override writerTips(_lane: string): Promise<ReadonlyMap<string, string>> {
    const tips = new Map<string, string>();
    for (const [writer, chain] of this.#entries) {
      const last = chain[chain.length - 1];
      if (last !== undefined) {
        tips.set(writer, last.sha);
      }
    }
    return Promise.resolve(tips);
  }

  override patchAt(_lane: string, event: EventId): Promise<PatchEntry | ConeRecoveryObstruction> {
    return Promise.resolve(new ConeRecoveryObstruction(event, 'unavailable'));
  }

  override patchesAfter(
    _lane: string,
    writerId: string,
    range: { readonly fromSha: string | null; readonly toSha: string },
  ): Promise<ConeWriterPatches> {
    const chain = this.#entries.get(writerId) ?? [];
    const startIndex = range.fromSha === null
      ? 0
      : chain.findIndex((entry) => entry.sha === range.fromSha) + 1;
    const endIndex = chain.findIndex((entry) => entry.sha === range.toSha);
    return Promise.resolve(new ConeWriterPatches(writerId, chain.slice(startIndex, endIndex + 1)));
  }
}

async function seedAliceAndBob(repo: SpikeRepository): Promise<{
  readonly aliceTip: string;
  readonly bobTip: string;
  readonly f0: ReadonlyMap<string, string>;
}> {
  const aliceEntry = await appendPatch(repo, entityAdmissionPatch({
    writer: 'alice',
    lamport: 1,
    dotCounter: 1,
    subject: 'task:api',
    properties: { status: 'todo' },
  }));
  const bobEntry = await appendPatch(repo, entityAdmissionPatch({
    writer: 'bob',
    lamport: 1,
    dotCounter: 1,
    subject: 'task:docs',
    properties: { status: 'open' },
  }));
  return {
    aliceTip: aliceEntry.sha,
    bobTip: bobEntry.sha,
    f0: new Map([['alice', aliceEntry.sha], ['bob', bobEntry.sha]]),
  };
}

describe('Spike #1435: frontier-relative verified derivations (Experiments 1-7)', () => {
  afterEach(disposeSpikeRepos);

  it('Exp 1: concurrent writer registration mid-rebuild leaves H_0 valid for F_0 and preserves Dave', async () => {
    const repo = await createSpikeRepo();
    const { f0 } = await seedAliceAndBob(repo);
    const h0Ref = `${LOCAL_REF_PREFIX}/${repo.lane}/derivations/exp1-h0`;
    let daveTip = '';

    const h0 = await repo.recovery.verifyFrontier({
      frontier: f0,
      derivationRef: h0Ref,
      onBeforeFinalize: async () => {
        const daveEntry = await appendPatch(repo, entityAdmissionPatch({
          writer: 'dave',
          lamport: 2,
          dotCounter: 1,
          subject: 'task:dave',
          properties: { status: 'new' },
        }));
        daveTip = daveEntry.sha;
      },
    });

    const daveRef = buildWriterRef(repo.lane, 'dave');
    expect(gitCmd(repo.directory, ['rev-parse', daveRef])).toBe(daveTip);
    expect(gitCmd(repo.directory, ['rev-parse', h0Ref])).toBe(h0.revision);
    expect(h0.patchesValidated).toBe(2);

    const liveTips = await repo.feed.writerTips(repo.lane);
    const support = Support.for(h0, liveTips);
    expect(support.lawMatch).toBe(true);
    expect(support.validity).toBe('verified');
    expect(support.coveredWriters).toEqual(['alice', 'bob']);
    expect(support.uncoveredWriters).toEqual(['dave']);
    expect(support.staleWriters).toEqual([]);
    expect(support.removedWriters).toEqual([]);
    expect(support.completeness).toBe('incomplete-uncovered-writers');
    expect(support.currency).toBe('historical');
    expect(support.disagreement).toBe('none');
    expect(support.obstructionCode).toBe(DerivedBasisRebuildRequiredError.CODE);
    expect(support.supportsCurrentRead).toBe(false);
    expect(support.supportsHistoricalReadAt(h0.frontier)).toBe(true);
    expect(support.blocksAbsenceProof).toBe(true);
    expect(support.blocksEntityScan).toBe(true);
  }, CASE_TIMEOUT_MS);

  it('Exp 2: current reads refuse fail-closed when a live writer is uncovered without replaying its prefix', async () => {
    const repo = await createSpikeRepo();
    const { f0 } = await seedAliceAndBob(repo);
    const h0 = await repo.recovery.verifyFrontier({ frontier: f0 });

    // Publish H_0 ({alice, bob}) as cone/head, then register Dave without updating cone/head.
    const published = await repo.store.publishBasis(ConeBasisHead.forLane(repo.lane), h0.basis, null);
    expect(published?.revision).toBe(h0.revision);
    await appendPatch(repo, entityAdmissionPatch({
      writer: 'dave',
      lamport: 2,
      dotCounter: 1,
      subject: 'task:dave',
      properties: { status: 'uncovered' },
    }));

    const liveTips = await repo.feed.writerTips(repo.lane);
    const support = Support.for(h0, liveTips);
    expect(support.supportsCurrentRead).toBe(false);
    expect(support.uncoveredWriters).toEqual(['dave']);
    expect(support.obstructionCode).toBe(DerivedBasisRebuildRequiredError.CODE);

    repo.feed.resetCounts();
    const cone = ConeLaneBasis.ofLane({ lane: repo.lane, store: repo.store, feed: repo.feed });
    await expect(cone.advanceForRead()).rejects.toMatchObject({
      code: DerivedBasisRebuildRequiredError.CODE,
    });
    expect(repo.feed.patchesDecoded).toBe(0);

    const executor = new ConeReadExecutor({
      graph: repo.lane,
      access: {
        authorizeRead: (request: WarpReadRequest) => Promise.resolve(new WarpReadGrant({
          authority: `spike:${request.observer.toString()}`,
          budget: ReadBudget.of({ records: 64, bytes: 4096, work: 64 }),
        })),
      },
      cone: () => Promise.resolve(cone),
    });
    const observation = await executor.read({
      observer: ObserverIdentity.of('person', 'reader'),
      purpose: Purpose.of('spike', 'verify', 1),
      budget: ReadBudget.of({ records: 64, bytes: 4096, work: 64 }),
      question: new NodeQuestion('task:api'),
    });
    const readings = await Array.fromAsync(observation);
    const receipt = await observation.receipt;
    expect(readings).toEqual([]);
    expect(receipt).toBeInstanceOf(FailedObservationReceipt);
    expect(receipt.status).toBe('failed');
    if (receipt instanceof FailedObservationReceipt) {
      expect(receipt.cause).toBe(DerivedBasisRebuildRequiredError.CODE);
    }
    expect(repo.feed.patchesDecoded).toBe(0);
  }, CASE_TIMEOUT_MS);

  it('Exp 3: pinned H_0 preserves historical observations at F_0 after Alice advances and Dave registers', async () => {
    const repo = await createSpikeRepo();
    const { aliceTip: aliceTip0, f0 } = await seedAliceAndBob(repo);
    const h0Ref = `${LOCAL_REF_PREFIX}/${repo.lane}/derivations/exp3-c0`;
    const h0 = await repo.recovery.verifyFrontier({ frontier: f0, derivationRef: h0Ref });

    const aliceUpdate = await appendPatch(repo, new Patch({
      writer: 'alice',
      lamport: 3,
      context: {},
      ops: [new NodePropSet('task:api', 'status', 'done')],
    }));
    await appendPatch(repo, entityAdmissionPatch({
      writer: 'dave',
      lamport: 4,
      dotCounter: 1,
      subject: 'task:dave',
      properties: { status: 'active' },
    }));

    expect(gitCmd(repo.directory, ['cat-file', '-t', h0.revision])).toBe('tree');
    expect(gitCmd(repo.directory, ['rev-parse', h0Ref])).toBe(h0.revision);

    const apiAtH0 = await repo.reader.neighbourhood(h0.root, 'task:api');
    const daveAtH0 = await repo.reader.node(h0.root, 'task:dave');
    expect(apiAtH0.getNodeProps('task:api')).toEqual({ status: 'todo' });
    expect(daveAtH0.isAlive()).toBe(false);

    const liveTips = await repo.feed.writerTips(repo.lane);
    const support = Support.for(h0, liveTips);
    expect(support.supportsCurrentRead).toBe(false);
    expect(support.supportsHistoricalReadAt(h0.frontier)).toBe(true);
    expect(support.staleWriters).toEqual([{
      writer: 'alice',
      coveredSha: aliceTip0,
      observedSha: aliceUpdate.sha,
    }]);
    expect(support.uncoveredWriters).toEqual(['dave']);
  }, CASE_TIMEOUT_MS);

  it('Exp 4: incremental extension decodes only the 4 uncovered delta patches and skips the 5 covered patches', async () => {
    const repo = await createSpikeRepo();
    await appendPatch(repo, entityAdmissionPatch({ writer: 'alice', lamport: 1, dotCounter: 1, subject: 'task:a1', properties: { step: 1 } }));
    await appendPatch(repo, new Patch({ writer: 'alice', lamport: 2, context: {}, ops: [new NodePropSet('task:a1', 'step', 2)] }));
    await appendPatch(repo, new Patch({ writer: 'alice', lamport: 3, context: {}, ops: [new NodePropSet('task:a1', 'step', 3)] }));
    await appendPatch(repo, entityAdmissionPatch({ writer: 'bob', lamport: 1, dotCounter: 1, subject: 'task:b1', properties: { step: 1 } }));
    await appendPatch(repo, new Patch({ writer: 'bob', lamport: 2, context: {}, ops: [new NodePropSet('task:b1', 'step', 2)] }));

    const f0 = await repo.feed.writerTips(repo.lane);
    repo.feed.resetCounts();
    const h0 = await repo.recovery.verifyFrontier({ frontier: f0 });
    expect(repo.feed.patchesDecoded).toBe(5);
    expect(h0.patchesValidated).toBe(5);

    // Append 2 patches on Alice (total 5) and 2 patches on Dave (total 2); Bob stays at 2.
    await appendPatch(repo, new Patch({ writer: 'alice', lamport: 4, context: {}, ops: [new NodePropSet('task:a1', 'step', 4)] }));
    await appendPatch(repo, new Patch({ writer: 'alice', lamport: 5, context: {}, ops: [new NodePropSet('task:a1', 'step', 5)] }));
    await appendPatch(repo, entityAdmissionPatch({ writer: 'dave', lamport: 1, dotCounter: 1, subject: 'task:dave', properties: { step: 1 } }));
    await appendPatch(repo, new Patch({ writer: 'dave', lamport: 2, context: {}, ops: [new NodePropSet('task:dave', 'step', 2)] }));

    const f1 = await repo.feed.writerTips(repo.lane);
    repo.feed.resetCounts();
    const h1 = await repo.recovery.extendCoverage(h0, f1);

    expect(repo.feed.patchesDecoded).toBe(4);
    expect(repo.feed.writersQueried).toEqual(['alice', 'dave']);
    expect(h1.patchesValidated).toBe(4);
    expect(h1.predecessorRevision).toBe(h0.revision);
    expect(Support.for(h1, f1).supportsCurrentRead).toBe(true);
    expect(Support.for(h1, f1).completeness).toBe('complete');

    expect((await repo.reader.neighbourhood(h1.root, 'task:a1')).getNodeProps('task:a1')).toEqual({ step: 5 });
    expect((await repo.reader.neighbourhood(h1.root, 'task:dave')).getNodeProps('task:dave')).toEqual({ step: 2 });
    expect((await repo.reader.neighbourhood(h1.root, 'task:b1')).getNodeProps('task:b1')).toEqual({ step: 2 });
  }, CASE_TIMEOUT_MS);

  it('Exp 5a & 5b: foreign-writer add-dots are rejected in both prefix and suffix while prior H_0 stays intact', async () => {
    const repo = await createSpikeRepo();
    const { f0 } = await seedAliceAndBob(repo);
    const h0Ref = `${LOCAL_REF_PREFIX}/${repo.lane}/derivations/exp5-h0`;
    const h0 = await repo.recovery.verifyFrontier({ frontier: f0, derivationRef: h0Ref });

    // 5b: Suffix — append real foreign-dot patch on writer 'eve' (claims Dot('alice', 77)).
    const forgedSuffixPatch = new Patch({
      writer: 'eve',
      lamport: 5,
      context: {},
      ops: [new NodeAdd('poison:suffix', new Dot('alice', 77))],
    });
    const forgedSuffixEntry = await appendPatch(repo, forgedSuffixPatch);
    const tipsWithEve = await repo.feed.writerTips(repo.lane);
    const badSuffixRef = `${LOCAL_REF_PREFIX}/${repo.lane}/derivations/exp5-bad-suffix`;

    await expect(
      repo.recovery.extendCoverage(h0, tipsWithEve, { derivationRef: badSuffixRef }),
    ).rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
    expect(await repo.history.readRef(badSuffixRef)).toBeNull();
    expect(await repo.history.readRef(h0Ref)).toBe(h0.revision);
    expect((await repo.reader.neighbourhood(h0.root, 'task:api')).getNodeProps('task:api')).toEqual({ status: 'todo' });
    expect(Support.for(h0, f0).supportsHistoricalReadAt(h0.frontier)).toBe(true);

    // 5a: Prefix — fresh scratch verification over a history containing Mallory's forged dot rejects with no laundering,
    // even when a pre-epoch basis ref already exists under cone/head.
    const prefixRepo = await createSpikeRepo();
    const validAlice = await appendPatch(prefixRepo, entityAdmissionPatch({
      writer: 'alice',
      lamport: 1,
      dotCounter: 1,
      subject: 'task:clean',
    }));
    const preEpochBasis = await prefixRepo.recovery.verifyFrontier({
      frontier: new Map([['alice', validAlice.sha]]),
      admissionLaw: LEGACY_UNVERIFIED_ADMISSION_LAW,
    });
    await prefixRepo.store.publishBasis(ConeBasisHead.forLane(prefixRepo.lane), preEpochBasis.basis, null);
    const forgedPrefixPatch = new Patch({
      writer: 'mallory',
      lamport: 2,
      context: {},
      ops: [new NodeAdd('poison:prefix', new Dot('alice', 99))],
    });
    const forgedPrefixEntry = await appendPatch(prefixRepo, forgedPrefixPatch);
    const prefixTips = await prefixRepo.feed.writerTips(prefixRepo.lane);
    const badPrefixRef = `${LOCAL_REF_PREFIX}/${prefixRepo.lane}/derivations/exp5-bad-prefix`;

    await expect(
      prefixRepo.recovery.verifyFrontier({ frontier: prefixTips, derivationRef: badPrefixRef }),
    ).rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
    expect(await prefixRepo.history.readRef(badPrefixRef)).toBeNull();

    // Defense-in-depth: even if a feed bypassed decode hydration, FrontierRelativeRecoverySpike enforces add-dot ownership directly.
    const bypassFeed = new DirectEntryFeed(new Map([
      ['alice', [validAlice]],
      ['mallory', [forgedPrefixEntry]],
      ['eve', [forgedSuffixEntry]],
    ]));
    const domainVerifier = new FrontierRelativeRecoverySpike({
      lane: prefixRepo.lane,
      store: prefixRepo.store,
      feed: bypassFeed,
    });
    await expect(
      domainVerifier.verifyFrontier({ frontier: new Map([['alice', validAlice.sha], ['mallory', forgedPrefixEntry.sha]]) }),
    ).rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
  }, CASE_TIMEOUT_MS);

  it('Exp 6: concurrent incompatible derivations coexist durably under distinct refs and refuse mismatched law', async () => {
    const repo = await createSpikeRepo();
    const { f0 } = await seedAliceAndBob(repo);
    await appendPatch(repo, entityAdmissionPatch({
      writer: 'dave',
      lamport: 2,
      dotCounter: 1,
      subject: 'task:dave',
    }));
    const f1 = await repo.feed.writerTips(repo.lane);

    const currentRef = `${LOCAL_REF_PREFIX}/${repo.lane}/derivations/exp6-current`;
    const legacyRef = `${LOCAL_REF_PREFIX}/${repo.lane}/derivations/exp6-legacy`;
    const f0Ref = `${LOCAL_REF_PREFIX}/${repo.lane}/derivations/exp6-f0`;

    const hCurrent = await repo.recovery.verifyFrontier({
      frontier: f1,
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationRef: currentRef,
    });
    const hLegacy = await repo.recovery.verifyFrontier({
      frontier: f1,
      admissionLaw: LEGACY_UNVERIFIED_ADMISSION_LAW,
      derivationRef: legacyRef,
    });
    const hF0 = await repo.recovery.verifyFrontier({
      frontier: f0,
      admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      derivationRef: f0Ref,
    });

    // All three derivation refs coexist durably in Git without clobbering one another.
    expect(gitCmd(repo.directory, ['rev-parse', currentRef])).toBe(hCurrent.revision);
    expect(gitCmd(repo.directory, ['rev-parse', legacyRef])).toBe(hLegacy.revision);
    expect(gitCmd(repo.directory, ['rev-parse', f0Ref])).toBe(hF0.revision);
    expect(hF0.revision).not.toBe(hCurrent.revision);

    const legacySupport = Support.for(hLegacy, f1, { requiredLaw: DERIVED_BASIS_ADMISSION_EPOCH });
    expect(legacySupport.lawMatch).toBe(false);
    expect(legacySupport.validity).toBe('refused');
    expect(legacySupport.disagreement).toBe('incompatible-law');
    expect(legacySupport.obstructionCode).toBe(E_DERIVATION_INCOMPATIBLE_LAW);
    expect(legacySupport.supportsCurrentRead).toBe(false);
    expect(legacySupport.supportsHistoricalReadAt(hLegacy.frontier)).toBe(false);

    const divergentSupport = Support.for(hF0, f0, {
      requiredLaw: DERIVED_BASIS_ADMISSION_EPOCH,
      compareWith: hCurrent,
    });
    expect(divergentSupport.lawMatch).toBe(true);
    expect(divergentSupport.disagreement).toBe('divergent-frontier');
    expect(divergentSupport.supportsCurrentRead).toBe(false);
  }, CASE_TIMEOUT_MS);

  it('Exp 7: interrupted extension leaves writers and H_0 untouched and restarts cleanly over uncovered deltas', async () => {
    const repo = await createSpikeRepo();
    const { f0 } = await seedAliceAndBob(repo);
    const h0Ref = `${LOCAL_REF_PREFIX}/${repo.lane}/derivations/exp7-h0`;
    const h1Ref = `${LOCAL_REF_PREFIX}/${repo.lane}/derivations/exp7-h1`;
    const h0 = await repo.recovery.verifyFrontier({ frontier: f0, derivationRef: h0Ref });

    await appendPatch(repo, new Patch({ writer: 'alice', lamport: 3, context: {}, ops: [new NodePropSet('task:api', 'status', 'in-progress')] }));
    await appendPatch(repo, entityAdmissionPatch({ writer: 'dave', lamport: 2, dotCounter: 1, subject: 'task:dave', properties: { status: 'queued' } }));
    await appendPatch(repo, new Patch({ writer: 'dave', lamport: 3, context: {}, ops: [new NodePropSet('task:dave', 'status', 'done')] }));

    const f1 = await repo.feed.writerTips(repo.lane);
    const refsBefore = gitCmd(repo.directory, ['for-each-ref', '--format=%(refname) %(objectname)', `refs/warp/${repo.lane}/writers/`]);

    await expect(repo.recovery.extendCoverage(h0, f1, {
      derivationRef: h1Ref,
      onBeforeFinalize: () => Promise.reject(new ConeRecordError('Injected mid-flight crash', { code: 'E_SPIKE_INTERRUPTED' })),
    })).rejects.toMatchObject({ code: 'E_SPIKE_INTERRUPTED' });

    expect(gitCmd(repo.directory, ['for-each-ref', '--format=%(refname) %(objectname)', `refs/warp/${repo.lane}/writers/`])).toBe(refsBefore);
    expect(await repo.history.readRef(h0Ref)).toBe(h0.revision);
    expect(await repo.history.readRef(h1Ref)).toBeNull();
    expect((await repo.reader.neighbourhood(h0.root, 'task:api')).getNodeProps('task:api')).toEqual({ status: 'todo' });

    repo.feed.resetCounts();
    const h1 = await repo.recovery.extendCoverage(h0, f1, { derivationRef: h1Ref });
    expect(repo.feed.patchesDecoded).toBe(3);
    expect(h1.patchesValidated).toBe(3);
    expect(h1.predecessorRevision).toBe(h0.revision);
    expect(gitCmd(repo.directory, ['rev-parse', h1Ref])).toBe(h1.revision);
    expect(Support.for(h1, f1).supportsCurrentRead).toBe(true);
    expect((await repo.reader.neighbourhood(h1.root, 'task:dave')).getNodeProps('task:dave')).toEqual({ status: 'done' });
  }, CASE_TIMEOUT_MS);
});
