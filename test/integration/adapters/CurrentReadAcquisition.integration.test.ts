import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ContentAddressableStore from '@git-stunts/git-cas';
import Plumbing from '@git-stunts/plumbing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import CompletedObservationReceipt from '../../../src/domain/api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../../src/domain/api/ContinuedCoverage.ts';
import Coordinate from '../../../src/domain/api/Coordinate.ts';
import EdgesAroundQuestion from '../../../src/domain/api/EdgesAroundQuestion.ts';
import NodePropertyQuestion from '../../../src/domain/api/NodePropertyQuestion.ts';
import NodeQuestion from '../../../src/domain/api/NodeQuestion.ts';
import ObserverIdentity from '../../../src/domain/api/ObserverIdentity.ts';
import type OpticObservation from '../../../src/domain/api/OpticObservation.ts';
import PageSize from '../../../src/domain/api/PageSize.ts';
import Purpose from '../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../src/domain/api/ReadBudget.ts';
import TraversalAperture from '../../../src/domain/api/TraversalAperture.ts';
import TraversalQuestion from '../../../src/domain/api/TraversalQuestion.ts';
import WarpAccessDenied from '../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../src/domain/api/WarpReadGrant.ts';
import WarpTraversalReadGrant from '../../../src/domain/api/WarpTraversalReadGrant.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import { E_HISTORICAL_BASIS_UNAVAILABLE } from '../../../src/domain/errors/HistoricalBasisUnavailableError.ts';
import { E_INVALID_WRITER_REF_NAMESPACE } from '../../../src/domain/errors/InvalidWriterRefNamespaceError.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../src/domain/errors/RecoveryBudgetError.ts';
import CapturedConeBasis from '../../../src/domain/services/cone/CapturedConeBasis.ts';
import ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeIngest from '../../../src/domain/services/cone/ConeIngest.ts';
import ConeLaneBasis from '../../../src/domain/services/cone/ConeLaneBasis.ts';
import type ConeRecoveryObstruction from '../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import { E_WRITER_REF_DELETED } from '../../../src/domain/services/cone/ConeWriterDeletedObstruction.ts';
import type ConeWriterDivergedObstruction from '../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeWriterPatches from '../../../src/domain/services/cone/ConeWriterPatches.ts';
import LaneConeScope from '../../../src/domain/services/cone/LaneConeScope.ts';
import { E_DERIVATION_CAUSAL_GAP } from '../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import { E_DERIVATION_DOT_REFUTED } from '../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import nodeCrypto from '../../../src/infrastructure/adapters/NodeCryptoSingleton.ts';
import FrontierDerivationService from '../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import HistoricalBasisResolver from '../../../src/domain/services/cone/recovery/HistoricalBasisResolver.ts';
import WitnessedFrontierDerivation from '../../../src/domain/services/cone/recovery/WitnessedFrontierDerivation.ts';
import ObservationAttemptId from '../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationBindings from '../../../src/domain/services/custody/ObservationBindings.ts';
import ObservationBudget from '../../../src/domain/services/custody/ObservationBudget.ts';
import ObservationCoordinate from '../../../src/domain/services/custody/ObservationCoordinate.ts';
import ObservationDependencyClaim from '../../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationDigest from '../../../src/domain/services/custody/ObservationDigest.ts';
import ObservationPreparation from '../../../src/domain/services/custody/ObservationPreparation.ts';
import ObservationQuestion from '../../../src/domain/services/custody/ObservationQuestion.ts';
import ObservationRecord from '../../../src/domain/services/custody/ObservationRecord.ts';
import ObservationUnavailable from '../../../src/domain/services/custody/ObservationUnavailable.ts';
import ResolvedObservation from '../../../src/domain/services/custody/ResolvedObservation.ts';
import ConeReadExecutor from '../../../src/domain/services/read/ConeReadExecutor.ts';
import HistoricalConeReadExecutor from '../../../src/domain/services/read/HistoricalConeReadExecutor.ts';
import ObservedWriteFrontier from '../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../src/domain/types/ObservedWriterHead.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../src/domain/types/ops/NodeRemove.ts';
import type { EventId } from '../../../src/domain/utils/EventId.ts';
import { buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import { CborPatchJournalAdapter } from '../../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import GitCasAssetStorageAdapter from '../../../src/infrastructure/adapters/GitCasAssetStorageAdapter.ts';
import GitConePatchFeedAdapter from '../../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitTimelineHistoryAdapter from '../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import SubstrateVersionGate from '../../../src/infrastructure/adapters/SubstrateVersionGate.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import codec from '../../../src/infrastructure/codecs/CborCodec.ts';
import ConePatchFeedPort, { type ConePatchRange } from '../../../src/ports/ConePatchFeedPort.ts';
import WarpAccessPort from '../../../src/ports/WarpAccessPort.ts';
import SeededRandomPort from '../../helpers/SeededRandomPort.ts';

const LANE = 'events';
const CASE_TIMEOUT_MS = 120_000;
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);
const GRANT = new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 16, bytes: 8192, work: 16 }) });

class MeteredRealFeed extends ConePatchFeedPort {
  readonly #inner: ConePatchFeedPort;
  tipScans = 0;
  patchesDecoded = 0;
  readonly writersQueried: string[] = [];
  onAfterTipScan: ((scanIndex: number) => Promise<void>) | null = null;

  constructor(inner: ConePatchFeedPort) {
    super();
    this.#inner = inner;
  }

  reset(): void {
    this.tipScans = 0;
    this.patchesDecoded = 0;
    this.writersQueried.length = 0;
  }

  override async writerTips(lane: string): Promise<ReadonlyMap<string, string>> {
    this.tipScans += 1;
    const tips = await this.#inner.writerTips(lane);
    if (this.onAfterTipScan !== null) {
      await this.onAfterTipScan(this.tipScans);
    }
    return tips;
  }

  override async patchAt(lane: string, event: EventId): Promise<PatchEntry | ConeRecoveryObstruction> {
    return await this.#inner.patchAt(lane, event);
  }

  override async patchesAfter(
    lane: string,
    writerId: string,
    range: ConePatchRange,
  ): Promise<ConeWriterPatches | ConeWriterDivergedObstruction> {
    this.writersQueried.push(writerId);
    const result = await this.#inner.patchesAfter(lane, writerId, range);
    if (result instanceof ConeWriterPatches) {
      this.patchesDecoded += result.entries.length;
    }
    return result;
  }

  override async verifyAncestry(
    lane: string,
    writerId: string,
    range: { readonly fromSha: string; readonly toSha: string },
  ): Promise<ConeWriterDivergedObstruction | null> {
    return await this.#inner.verifyAncestry(lane, writerId, range);
  }
}

type TestRepo = Readonly<{
  readonly directory: string;
  readonly history: GitTimelineHistoryAdapter;
  readonly journal: CborPatchJournalAdapter;
  readonly store: GitConeRecordStoreAdapter;
  readonly feed: MeteredRealFeed;
  readonly close: () => Promise<void>;
}>;

const openRepos: TestRepo[] = [];

async function disposeRepos(): Promise<void> {
  for (const repo of openRepos.splice(0)) {
    await repo.close();
  }
}

async function createRepo(): Promise<TestRepo> {
  const directory = await mkdtemp(join(tmpdir(), 'warp-slice6-'));
  const plumbing = await Plumbing.createDefault({ cwd: directory });
  await plumbing.execute({ args: ['init', '--quiet'] });
  await plumbing.execute({ args: ['config', 'user.email', 'slice6@example.invalid'] });
  await plumbing.execute({ args: ['config', 'user.name', 'Slice 6'] });
  const history = new GitTimelineHistoryAdapter({ plumbing });
  await new SubstrateVersionGate(history, DEFAULT_COMMIT_MESSAGE_CODEC).ensure(LANE);
  const cas = ContentAddressableStore.createCbor({ plumbing, applicationRefPrefixes: ['refs/warp/'] });
  const journal = new CborPatchJournalAdapter({
    assetStorage: new GitCasAssetStorageAdapter({ cas }),
    cas,
    codec,
    commitReader: history,
    graph: LANE,
  });
  const store = new GitConeRecordStoreAdapter({ history, codec, random: new SeededRandomPort() });
  const rawFeed = new GitConePatchFeedAdapter({ history, journal, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC });
  const feed = new MeteredRealFeed(rawFeed);
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) { return; }
    closed = true;
    try { await history.close(); } finally { await rm(directory, { recursive: true, force: true }); }
  };
  const repo: TestRepo = Object.freeze({ directory, history, journal, store, feed, close });
  openRepos.push(repo);
  return repo;
}

async function appendPatch(repo: TestRepo, patch: Patch): Promise<PatchEntry> {
  const targetRef = buildWriterRef(LANE, patch.writer);
  const head = await repo.history.readRef(targetRef);
  const published = await repo.journal.appendPatch({
    patch,
    graph: LANE,
    writer: patch.writer,
    targetRef,
    expectedHead: head,
    parent: head,
    attachments: [],
  });
  return new PatchEntry({ sha: published.sha, patch });
}

function observedFrom(entries: readonly PatchEntry[]): ObservedWriteFrontier {
  return new ObservedWriteFrontier(
    LANE,
    entries.map((entry) => new ObservedWriterHead(entry.patch.writer, entry.sha, entry.patch.lamport)),
  );
}

function accessOf(decision: WarpReadGrant | WarpTraversalReadGrant | WarpAccessDenied): WarpAccessPort {
  return new (class extends WarpAccessPort {
    override authorizeRead(): Promise<WarpReadGrant | WarpTraversalReadGrant | WarpAccessDenied> { return Promise.resolve(decision); }
    override authorizeWrite(): Promise<WarpAccessDenied> { return Promise.resolve(new WarpAccessDenied('read-only')); }
  })();
}

async function drain(observation: OpticObservation) {
  const answers = await Array.fromAsync(observation);
  const receipt = await observation.receipt;
  return { answers, receipt };
}

describe('Current-read acquisition and O(1) historical resolution on real Git (#1484)', () => {
  afterEach(disposeRepos);

  it('refuses malformed writer-namespace refs with E_INVALID_WRITER_REF_NAMESPACE and zero charges', async () => {
    const repo = await createRepo();
    const a1 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('task:1', new Dot('alice', 1))],
    }));
    await repo.history.updateRef(`refs/warp/${LANE}/writers/nested/bad`, a1.sha);

    const cone = ConeLaneBasis.ofLane({ lane: LANE, store: repo.store, feed: repo.feed });
    const executor = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => cone });
    const { answers, receipt } = await drain(await executor.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    }));
    expect(answers).toEqual([]);
    expect(receipt).toMatchObject({ status: 'failed', cause: E_INVALID_WRITER_REF_NAMESPACE, records: 0, bytes: 0 });
  }, CASE_TIMEOUT_MS);

  it('refuses writer-ref deletion both before T_1 and between T_1 and T_2 with E_WRITER_REF_DELETED', async () => {
    const repo = await createRepo();
    await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('task:a', new Dot('alice', 1))],
    }));
    await appendPatch(repo, new Patch({
      writer: 'bob', lamport: 1, context: { bob: 1 },
      ops: [new NodeAdd('task:b', new Dot('bob', 1))],
    }));

    const cone = ConeLaneBasis.ofLane({ lane: LANE, store: repo.store, feed: repo.feed });
    const executor = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => cone });
    expect((await drain(await executor.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:a'),
    }))).receipt).toMatchObject({ status: 'completed', records: 1 });

    // 1. Delete bob before T_1 -> E_WRITER_REF_DELETED.
    await repo.history.deleteRef(buildWriterRef(LANE, 'bob'));
    expect((await drain(await executor.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:a'),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_WRITER_REF_DELETED, records: 0, bytes: 0 });

    // 2. Delete alice between T_1 and T_2 on a fresh repo/cone -> E_WRITER_REF_DELETED.
    const repo2 = await createRepo();
    await appendPatch(repo2, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('task:a', new Dot('alice', 1))],
    }));
    repo2.feed.onAfterTipScan = async (scan) => {
      if (scan === 1) {
        await repo2.history.deleteRef(buildWriterRef(LANE, 'alice'));
      }
    };
    const cone2 = ConeLaneBasis.ofLane({ lane: LANE, store: repo2.store, feed: repo2.feed });
    const exec2 = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => cone2 });
    expect((await drain(await exec2.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:a'),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_WRITER_REF_DELETED, records: 0, bytes: 0 });
  }, CASE_TIMEOUT_MS);

  it('refuses writer rollback/non-FF rewrite, duplicate-dot ref recreation, and positively refuted dots', async () => {
    // 1. Writer rollback / non-FF rewrite -> cone_writer_diverged.
    const repo = await createRepo();
    const a1 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('task:1', new Dot('alice', 1))],
    }));
    await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 2 },
      ops: [new NodeAdd('task:2', new Dot('alice', 2))],
    }));
    const cone = ConeLaneBasis.ofLane({ lane: LANE, store: repo.store, feed: repo.feed });
    const executor = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => cone });
    expect((await drain(await executor.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    }))).receipt).toMatchObject({ status: 'completed' });

    // Force-reset alice back to a1 (non-FF rollback).
    await repo.history.updateRef(buildWriterRef(LANE, 'alice'), a1.sha);
    expect((await drain(await executor.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    }))).receipt).toMatchObject({ status: 'failed', cause: 'cone_writer_diverged', records: 0, bytes: 0 });

    // 2. Duplicate dot reuse -> cone_shared_dot.
    const dupRepo = await createRepo();
    await appendPatch(dupRepo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('task:1', new Dot('alice', 1))],
    }));
    await appendPatch(dupRepo, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 1 },
      ops: [new NodeAdd('task:2', new Dot('alice', 1))],
    }));
    await appendPatch(dupRepo, new Patch({
      writer: 'alice', lamport: 3, context: { alice: 1 },
      ops: [new NodeRemove('task:1', ['alice:1'])],
    }));
    const dupCone = ConeLaneBasis.ofLane({ lane: LANE, store: dupRepo.store, feed: dupRepo.feed });
    const dupExec = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => dupCone });
    expect((await drain(await dupExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    }))).receipt).toMatchObject({ status: 'failed', cause: 'cone_shared_dot', records: 0, bytes: 0 });

    // 3. Positively refuted dot (never minted by alice) -> E_DERIVATION_DOT_REFUTED.
    const refRepo = await createRepo();
    const r1 = await appendPatch(refRepo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 2 },
      ops: [new NodeAdd('task:1', new Dot('alice', 2))],
    }));
    await appendPatch(refRepo, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 2 },
      ops: [new NodeRemove('task:1', ['alice:1'])],
      observedFrontier: observedFrom([r1]),
    }));
    const refCone = ConeLaneBasis.ofLane({ lane: LANE, store: refRepo.store, feed: refRepo.feed });
    const refExec = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => refCone });
    expect((await drain(await refExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_DERIVATION_DOT_REFUTED, records: 0, bytes: 0 });
  }, CASE_TIMEOUT_MS);

  it('retries concurrent new-writer registration delta-only within one cumulative guard and fails closed on exhaustion', async () => {
    const repo = await createRepo();
    const a1 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('task:a', new Dot('alice', 1)), new NodePropSet('task:a', 'v', 'a1')],
    }));
    repo.feed.onAfterTipScan = async (scan) => {
      if (scan === 1) {
        await appendPatch(repo, new Patch({
          writer: 'dave', lamport: 2, context: { alice: 1, dave: 1 },
          ops: [new NodeAdd('task:d', new Dot('dave', 1)), new NodePropSet('task:d', 'v', 'd1')],
          observedFrontier: observedFrom([a1]),
        }));
      }
    };

    const cone = ConeLaneBasis.ofLane({ lane: LANE, store: repo.store, feed: repo.feed });
    const executor = new ConeReadExecutor({
      graph: LANE,
      access: accessOf(GRANT),
      cone: async () => cone,
      acquisitionGuard: { maxAttempts: 4, maxPatchDecodes: 2 },
    });
    const res = await drain(await executor.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('task:d', 'v'),
    }));
    expect(res.answers).toMatchObject([{ subject: 'task:d', key: 'v', present: true, value: 'd1' }]);
    expect(res.receipt).toMatchObject({ status: 'completed', records: 1 });
    // Attempt 1 decoded alice; Attempt 2 decoded ONLY dave (delta-only, never re-reading alice).
    expect(repo.feed.writersQueried).toEqual(['alice', 'dave']);
    expect(repo.feed.patchesDecoded).toBe(2);

    // Exhausting cumulative guard across attempts fails closed with E_RECOVERY_BUDGET_EXHAUSTED and records: 0, bytes: 0.
    const tightRepo = await createRepo();
    const ta1 = await appendPatch(tightRepo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('task:a', new Dot('alice', 1))],
    }));
    tightRepo.feed.onAfterTipScan = async (scan) => {
      if (scan === 1) {
        await appendPatch(tightRepo, new Patch({
          writer: 'dave', lamport: 2, context: { alice: 1, dave: 1 },
          ops: [new NodeAdd('task:d', new Dot('dave', 1))],
          observedFrontier: observedFrom([ta1]),
        }));
      }
    };
    const tightCone = ConeLaneBasis.ofLane({ lane: LANE, store: tightRepo.store, feed: tightRepo.feed });
    const tightExec = new ConeReadExecutor({
      graph: LANE,
      access: accessOf(GRANT),
      cone: async () => tightCone,
      acquisitionGuard: { maxAttempts: 4, maxPatchDecodes: 1 },
    });
    expect((await drain(await tightExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:a'),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_RECOVERY_BUDGET_EXHAUSTED, records: 0, bytes: 0 });
  }, CASE_TIMEOUT_MS);

  it('enforces paired-graph observer-relative noninterference and zero ref/store reads on denied requests', async () => {
    const baseRepo = await createRepo();
    await appendPatch(baseRepo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('visible', new Dot('alice', 1)), new NodePropSet('visible', 'label', 'stable')],
    }));
    const baseExec = new ConeReadExecutor({
      graph: LANE,
      access: accessOf(GRANT),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: baseRepo.store, feed: baseRepo.feed }),
    });
    const baseRes = await drain(await baseExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('visible', 'label'),
    }));

    const pairedRepo = await createRepo();
    await appendPatch(pairedRepo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('visible', new Dot('alice', 1)), new NodePropSet('visible', 'label', 'stable')],
    }));
    let hiddenSha = '';
    pairedRepo.feed.onAfterTipScan = async (scan) => {
      if (scan === 1) {
        hiddenSha = (await appendPatch(pairedRepo, new Patch({
          writer: 'hidden', lamport: 1, context: { hidden: 1 },
          ops: [new NodeAdd('secret', new Dot('hidden', 1)), new NodePropSet('secret', 'blob', 'z'.repeat(4096))],
        }))).sha;
      }
    };
    const pairedExec = new ConeReadExecutor({
      graph: LANE,
      access: accessOf(GRANT),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: pairedRepo.store, feed: pairedRepo.feed }),
    });
    const pairedRes = await drain(await pairedExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('visible', 'label'),
    }));
    expect((await pairedRepo.store.readBasis(ConeBasisHead.forLane(LANE)))?.basis.frontier.position('hidden')?.sha).toBe(hiddenSha);
    expect(pairedRes.answers).toEqual(baseRes.answers);
    expect(pairedRes.receipt).toMatchObject({
      status: 'completed',
      records: baseRes.receipt.records,
      bytes: baseRes.receipt.bytes,
    });

    // Denied request performs zero writerTips and zero store reads.
    baseRepo.feed.reset();
    const readBasisSpy = vi.spyOn(baseRepo.store, 'readBasis');
    const deniedExec = new ConeReadExecutor({
      graph: LANE,
      access: accessOf(new WarpAccessDenied('unauthorized')),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: baseRepo.store, feed: baseRepo.feed }),
    });
    expect((await drain(await deniedExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('visible'),
    }))).receipt).toMatchObject({ status: 'refused', records: 0, bytes: 0 });
    expect(baseRepo.feed.tipScans).toBe(0);
    expect(readBasisSpy).not.toHaveBeenCalled();
  }, CASE_TIMEOUT_MS);

  it('resolves historical Coordinate reads in O(1) without writerTips or patchesAfter, enforces ReadBudget, and fails closed when unmaterialized', async () => {
    const repo = await createRepo();
    const a1 = await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('task:1', new Dot('alice', 1)), new NodePropSet('task:1', 'phase', 'v1')],
    }));
    const derivationService = new FrontierDerivationService({
      lane: LANE,
      store: repo.store,
      feed: repo.feed,
      anchorDerivation: async (id, stored) => await repo.store.anchorDerivation(LANE, id, stored),
    });
    const h1 = await derivationService.verifyWitnessedFrontier({
      frontier: new Map([['alice', a1.sha]]),
      derivationId: 'hist-v1',
    });
    if (!(h1 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }

    // Advance live history to v2 — historical read at Coordinate for H1 must still return v1.
    await appendPatch(repo, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 1 },
      ops: [new NodePropSet('task:1', 'phase', 'v2')],
      observedFrontier: observedFrom([a1]),
    }));

    const digest = new ObservationDigest('e'.repeat(64));
    const attempt = new ObservationAttemptId('f'.repeat(32));
    const coord = Coordinate.parse(new ObservationCoordinate({ attemptId: attempt, binding: digest, record: digest }).toString());
    const resolved = new ResolvedObservation({
      preparation: new ObservationPreparation(attempt, new ObservationBindings({
        basis: h1.derivation.revision,
        observer: OBSERVER.toString(),
        question: new ObservationQuestion('node.property/v1', 1),
        purpose: PURPOSE.toString(),
        budget: new ObservationBudget(GRANT.budget),
        evidence: [],
        dependencies: ObservationDependencyClaim.NONE,
        writePremise: null,
      })),
      record: new ObservationRecord({ preparation: digest, support: digest, core: digest, publication: null }),
      core: new Uint8Array([1]),
    });

    repo.feed.reset();
    const listRefsSpy = vi.spyOn(repo.history, 'readRefTargets');
    const resolver = new HistoricalBasisResolver({
      lane: LANE,
      store: repo.store,
      custody: { resolve: async () => resolved },
      readDerivationRef: async (ref) => await repo.history.readRef(ref),
    });
    const historicalExec = new HistoricalConeReadExecutor({
      graph: LANE, store: repo.store, access: accessOf(GRANT), resolver,
    });

    const histRes = await drain(await historicalExec.read({
      target: { kind: 'coordinate', coordinate: coord },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('task:1', 'phase'),
    }));
    expect(histRes.answers).toMatchObject([{ subject: 'task:1', key: 'phase', present: true, value: 'v1' }]);
    expect(histRes.receipt).toMatchObject({ status: 'completed', records: 1 });
    expect(repo.feed.tipScans).toBe(0);
    expect(repo.feed.patchesDecoded).toBe(0);
    expect(listRefsSpy).not.toHaveBeenCalled();

    // Derivation ref O(1) read also succeeds with 0 for-each-ref / 0 patchesAfter.
    const derivRes = await drain(await historicalExec.read({
      target: { kind: 'derivation', derivationId: 'hist-v1' },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('task:1', 'phase'),
    }));
    expect(derivRes.answers).toMatchObject([{ value: 'v1' }]);
    expect(listRefsSpy).not.toHaveBeenCalled();

    // ReadBudget enforcement on historical read (1 byte limit exhausts before yielding the property reading).
    const tightHist = new HistoricalConeReadExecutor({
      graph: LANE,
      store: repo.store,
      access: accessOf(new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 1, bytes: 1, work: 1 }) })),
      resolver,
    });
    expect((await drain(await tightHist.read({
      target: { kind: 'coordinate', coordinate: coord },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('task:1', 'phase'),
    }))).receipt).toMatchObject({ status: 'budget-exhausted', records: 1, bytes: 0 });

    // Unmaterialized historical basis fails closed with E_HISTORICAL_BASIS_UNAVAILABLE, records: 0, bytes: 0, and 0 fallback scans.
    const unavailExec = new HistoricalConeReadExecutor({
      graph: LANE,
      store: repo.store,
      access: accessOf(GRANT),
      resolver: new HistoricalBasisResolver({
        lane: LANE,
        store: repo.store,
        custody: { resolve: async () => new ObservationUnavailable('not-retained') },
      }),
    });
    expect((await drain(await unavailExec.read({
      target: { kind: 'coordinate', coordinate: coord },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_HISTORICAL_BASIS_UNAVAILABLE, records: 0, bytes: 0 });
    expect(listRefsSpy).not.toHaveBeenCalled();
    expect(repo.feed.tipScans).toBe(0);
    expect(repo.feed.patchesDecoded).toBe(0);

    // M-A-6: Real-Git missing revision OID on HistoricalBasisResolver fails closed with E_HISTORICAL_BASIS_UNAVAILABLE.
    await expect(resolver.fromRevision('0'.repeat(40))).rejects.toMatchObject({ code: E_HISTORICAL_BASIS_UNAVAILABLE });
    expect((await drain(await historicalExec.read({
      target: { kind: 'revision', revision: '0'.repeat(40) },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_HISTORICAL_BASIS_UNAVAILABLE, records: 0, bytes: 0 });
  }, CASE_TIMEOUT_MS);

  it('graduates real-Git adversarial probes M-A-1..M-A-5 (cold-start delta gaps/refuted dots, empty-repo race, cross-attempt deletion, traversal capture)', async () => {
    // M-A-1: Existing cone/head + torn-causal-gap delta -> E_DERIVATION_CAUSAL_GAP, cone/head unchanged, records: 0, bytes: 0.
    const r1 = await createRepo();
    await appendPatch(r1, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await new ConeIngest({ store: r1.store, feed: r1.feed, scope: new LaneConeScope(LANE) }).advance();
    const head1 = await r1.store.readBasis(ConeBasisHead.forLane(LANE));
    await appendPatch(r1, new Patch({ writer: 'bob', lamport: 2, context: { alice: 2, bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));
    const exec1 = new ConeReadExecutor({
      graph: LANE, access: accessOf(GRANT),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: r1.store, feed: r1.feed }),
      acquisitionGuard: { maxAttempts: 2 },
    });
    expect((await drain(await exec1.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1') }))).receipt)
      .toMatchObject({ status: 'failed', cause: E_DERIVATION_CAUSAL_GAP, records: 0, bytes: 0 });
    expect((await r1.store.readBasis(ConeBasisHead.forLane(LANE)))?.revision).toBe(head1?.revision);

    // M-A-2: Existing cone/head + positively-refuted dot delta -> E_DERIVATION_DOT_REFUTED, cone/head unchanged, records: 0, bytes: 0.
    const r2 = await createRepo();
    await appendPatch(r2, new Patch({ writer: 'alice', lamport: 1, context: { alice: 2 }, ops: [new NodeAdd('n1', new Dot('alice', 2))] }));
    await new ConeIngest({ store: r2.store, feed: r2.feed, scope: new LaneConeScope(LANE) }).advance();
    const head2 = await r2.store.readBasis(ConeBasisHead.forLane(LANE));
    await appendPatch(r2, new Patch({ writer: 'bob', lamport: 2, context: { alice: 2 }, ops: [new NodeRemove('n1', ['alice:1'])] }));
    const exec2 = new ConeReadExecutor({
      graph: LANE, access: accessOf(GRANT),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: r2.store, feed: r2.feed }),
    });
    expect((await drain(await exec2.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1') }))).receipt)
      .toMatchObject({ status: 'failed', cause: E_DERIVATION_DOT_REFUTED, records: 0, bytes: 0 });
    expect((await r2.store.readBasis(ConeBasisHead.forLane(LANE)))?.revision).toBe(head2?.revision);

    // M-A-3: Empty repo T_1={} races T_2={bob: torn} -> Retry Attempt 2 catches E_DERIVATION_CAUSAL_GAP, cone/head stays null.
    const r3 = await createRepo();
    r3.feed.onAfterTipScan = async (scan) => {
      if (scan === 1) {
        await appendPatch(r3, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));
      }
    };
    const exec3 = new ConeReadExecutor({
      graph: LANE, access: accessOf(GRANT),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: r3.store, feed: r3.feed }),
      acquisitionGuard: { maxAttempts: 2 },
    });
    expect((await drain(await exec3.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n2') }))).receipt)
      .toMatchObject({ status: 'failed', cause: E_DERIVATION_CAUSAL_GAP, records: 0, bytes: 0 });
    expect(await r3.store.readBasis(ConeBasisHead.forLane(LANE))).toBeNull();

    // M-A-4: Attempt 1 T_2 sees dave, deleted before Attempt 2 T_1 -> E_WRITER_REF_DELETED.
    const r4 = await createRepo();
    await appendPatch(r4, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    r4.feed.onAfterTipScan = async (scan) => {
      if (scan === 1) {
        await appendPatch(r4, new Patch({ writer: 'dave', lamport: 1, context: { dave: 1 }, ops: [new NodeAdd('n2', new Dot('dave', 1))] }));
      } else if (scan === 2) {
        await r4.history.deleteRef(buildWriterRef(LANE, 'dave'));
      }
    };
    const exec4 = new ConeReadExecutor({
      graph: LANE, access: accessOf(GRANT),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: r4.store, feed: r4.feed }),
    });
    expect((await drain(await exec4.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1') }))).receipt)
      .toMatchObject({ status: 'failed', cause: E_WRITER_REF_DELETED, records: 0, bytes: 0 });

    // M-A-5a & M-A-5b: Traversal with malformed writers/nested/bad -> E_INVALID_WRITER_REF_NAMESPACE;
    // worldline traversal after deleting bob -> E_WRITER_REF_DELETED.
    const r5 = await createRepo();
    const a5 = await appendPatch(r5, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await appendPatch(r5, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));
    const cone5 = ConeLaneBasis.ofLane({ lane: LANE, store: r5.store, feed: r5.feed });
    await cone5.advance();
    const aperture = TraversalAperture.of({ origin: 'n1', maxDepth: 1 });
    const travGrant = new WarpTraversalReadGrant({ authority: 'reader', budget: GRANT.budget, aperture });

    await r5.history.updateRef(`refs/warp/${LANE}/writers/nested/bad`, a5.sha);
    const exec5a = new ConeReadExecutor({
      graph: LANE, access: accessOf(travGrant), cone: async () => cone5,
      captureTraversal: async () => await CapturedConeBasis.of(nodeCrypto, LANE, { seedRevision: null, tips: await r5.feed.writerTips(LANE) }),
    });
    expect((await drain(await exec5a.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(2)),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_INVALID_WRITER_REF_NAMESPACE, records: 0, bytes: 0 });

    await r5.history.deleteRef(`refs/warp/${LANE}/writers/nested/bad`);
    const head5 = await r5.store.readBasis(ConeBasisHead.forLane(LANE));
    await r5.history.deleteRef(buildWriterRef(LANE, 'bob'));
    const exec5b = new ConeReadExecutor({
      graph: LANE, access: accessOf(travGrant), cone: async () => cone5,
      captureTraversal: async () => await CapturedConeBasis.of(nodeCrypto, LANE, {
        seedRevision: head5?.revision ?? null, tips: await r5.feed.writerTips(LANE),
      }),
    });
    expect((await drain(await exec5b.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(2)),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_WRITER_REF_DELETED, records: 0, bytes: 0 });
  }, CASE_TIMEOUT_MS);

  it('graduates real-Git Round 3 probes (1A, 1B, 1C, 2/M-A-8, 3/F-8, 4/F-9, 5/F-10)', async () => {
    // Probes 1A & 1B: warm cone/head {alice, dave} -> bob -> carol observing previously unreferenced dave:1
    // succeeds both across sample-stale retry (1A) and across sequential reads (1B).
    const r1a = await createRepo();
    await appendPatch(r1a, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    await appendPatch(r1a, new Patch({ writer: 'dave', lamport: 1, context: { dave: 1 }, ops: [new NodeAdd('d1', new Dot('dave', 1))] }));
    await new ConeIngest({ store: r1a.store, feed: r1a.feed, scope: new LaneConeScope(LANE) }).advance();
    await appendPatch(r1a, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    r1a.feed.onAfterTipScan = async (scan) => {
      if (scan === 1) {
        await appendPatch(r1a, new Patch({ writer: 'carol', lamport: 3, context: { dave: 1, carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))] }));
      }
    };
    const cone1a = ConeLaneBasis.ofLane({ lane: LANE, store: r1a.store, feed: r1a.feed });
    const exec1a = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => cone1a });
    expect((await drain(await exec1a.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('c1') }))).receipt)
      .toMatchObject({ status: 'completed' });

    const r1b = await createRepo();
    await appendPatch(r1b, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    await appendPatch(r1b, new Patch({ writer: 'dave', lamport: 1, context: { dave: 1 }, ops: [new NodeAdd('d1', new Dot('dave', 1))] }));
    await new ConeIngest({ store: r1b.store, feed: r1b.feed, scope: new LaneConeScope(LANE) }).advance();
    await appendPatch(r1b, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const cone1b = ConeLaneBasis.ofLane({ lane: LANE, store: r1b.store, feed: r1b.feed });
    const exec1b = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => cone1b });
    expect((await drain(await exec1b.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('b1') }))).receipt)
      .toMatchObject({ status: 'completed' });
    await appendPatch(r1b, new Patch({ writer: 'carol', lamport: 3, context: { dave: 1, carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))] }));
    expect((await drain(await exec1b.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('c1') }))).receipt)
      .toMatchObject({ status: 'completed' });

    // Probe 1C: warm cone/head with dave:2 (skipping dave:1) -> bob -> Read 1 -> carol fabricates remove of dave:1 -> E_DERIVATION_DOT_REFUTED.
    const r1c = await createRepo();
    await appendPatch(r1c, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    await appendPatch(r1c, new Patch({ writer: 'dave', lamport: 1, context: { dave: 2 }, ops: [new NodeAdd('d2', new Dot('dave', 2))] }));
    await new ConeIngest({ store: r1c.store, feed: r1c.feed, scope: new LaneConeScope(LANE) }).advance();
    await appendPatch(r1c, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const cone1c = ConeLaneBasis.ofLane({ lane: LANE, store: r1c.store, feed: r1c.feed });
    const exec1c = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => cone1c });
    expect((await drain(await exec1c.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('b1') }))).receipt)
      .toMatchObject({ status: 'completed' });
    await appendPatch(r1c, new Patch({ writer: 'carol', lamport: 3, context: { dave: 2, carol: 1 }, ops: [new NodeRemove('d2', ['dave:1'])] }));
    expect((await drain(await exec1c.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('d2') }))).receipt)
      .toMatchObject({ status: 'failed', cause: E_DERIVATION_DOT_REFUTED, records: 0, bytes: 0 });

    // Probe 2 (M-A-8): concurrent new writer bob advances cone/head between captureTraversal and advanceCaptured -> succeeds on captured cut!
    const r2 = await createRepo();
    const a2 = await appendPatch(r2, new Patch({ writer: 'alice', lamport: 1, context: { alice: 3 },
      ops: [new NodeAdd('n1', new Dot('alice', 1)), new NodeAdd('n0', new Dot('alice', 2)), new EdgeAdd({ from: 'n1', to: 'n0', label: 'early', dot: new Dot('alice', 3) })] }));
    const cone2 = ConeLaneBasis.ofLane({ lane: LANE, store: r2.store, feed: r2.feed });
    const cap2 = await CapturedConeBasis.of(nodeCrypto, LANE, { seedRevision: null, tips: new Map([['alice', a2.sha]]) });
    const b2 = await appendPatch(r2, new Patch({
      writer: 'bob', lamport: 1, context: { bob: 2 },
      ops: [new NodeAdd('n2', new Dot('bob', 1)), new EdgeAdd({ from: 'n1', to: 'n2', label: 'late', dot: new Dot('bob', 2) })],
    }));
    await cone2.advance();
    const aperture2 = TraversalAperture.of({ origin: 'n1', maxDepth: 1 });
    const travGrant2 = new WarpTraversalReadGrant({ authority: 'reader', budget: GRANT.budget, aperture: aperture2 });
    const exec2 = new ConeReadExecutor({ graph: LANE, access: accessOf(travGrant2), cone: async () => cone2, captureTraversal: async () => cap2 });
    const trav2Res = await drain(await exec2.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture2, PageSize.of(4)),
    }));
    expect(trav2Res.receipt).toMatchObject({ status: 'completed' });
    expect(trav2Res.answers.map((ans) => ('to' in ans ? `${ans.from}>${ans.to}` : null))).toEqual(['n1>n0']);
    expect((await r2.store.readBasis(ConeBasisHead.forLane(LANE)))?.basis.frontier.position('bob')?.sha).toBe(b2.sha);

    // Probe 3 (F-8): foldCommitted advances cone/head ahead of cached seed -> next read adopts cone/head with 0 patch decodes.
    const r3 = await createRepo();
    let prevSha: string | null = (await appendPatch(r3, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }))).sha;
    const cone3 = ConeLaneBasis.ofLane({ lane: LANE, store: r3.store, feed: r3.feed });
    const exec3 = new ConeReadExecutor({
      graph: LANE, access: accessOf(GRANT), cone: async () => cone3, acquisitionGuard: { maxPatchDecodes: 2 },
    });
    expect((await drain(await exec3.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1') }))).receipt)
      .toMatchObject({ status: 'completed' });
    for (let i = 2; i <= 6; i += 1) {
      const e = await appendPatch(r3, new Patch({
        writer: 'alice', lamport: i, context: { alice: i }, ops: [new NodeAdd(`n${String(i)}`, new Dot('alice', i))],
      }));
      await cone3.foldCommitted(e, prevSha);
      prevSha = e.sha;
    }
    r3.feed.patchesDecoded = 0;
    expect((await drain(await exec3.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n6') }))).receipt)
      .toMatchObject({ status: 'completed' });
    expect(r3.feed.patchesDecoded).toBe(0);

    // Probe 4 (F-9): HistoricalConeReadExecutor binds asked.target across pages and refuses mismatched target.
    const r4 = await createRepo();
    const ha1 = await appendPatch(r4, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [
        new NodeAdd('n1', new Dot('alice', 1)), new NodeAdd('n2', new Dot('alice', 2)), new NodeAdd('n3', new Dot('alice', 3)),
        new EdgeAdd({ from: 'n1', to: 'n2', label: 'e1', dot: new Dot('alice', 4) }),
        new EdgeAdd({ from: 'n1', to: 'n3', label: 'e2', dot: new Dot('alice', 5) }),
      ],
    }));
    const dSvc = new FrontierDerivationService({ lane: LANE, store: r4.store, feed: r4.feed });
    const rev1 = await dSvc.verifyWitnessedFrontier({ frontier: new Map([['alice', ha1.sha]]) });
    if (!(rev1 instanceof WitnessedFrontierDerivation)) { throw new Error('expected rev1'); }
    const hb1 = await appendPatch(r4, new Patch({ writer: 'bob', lamport: 2, context: { alice: 5, bob: 1 }, ops: [new NodeAdd('n4', new Dot('bob', 1))] }));
    const rev2 = await dSvc.verifyWitnessedFrontier({ frontier: new Map([['alice', ha1.sha], ['bob', hb1.sha]]) });
    if (!(rev2 instanceof WitnessedFrontierDerivation)) { throw new Error('expected rev2'); }
    const histExec = new HistoricalConeReadExecutor({
      graph: LANE, store: r4.store, access: accessOf(GRANT), resolver: new HistoricalBasisResolver({ lane: LANE, store: r4.store }),
    });
    const eq = new EdgesAroundQuestion('n1', PageSize.of(1));
    const hp1 = await drain(await histExec.read({ target: { kind: 'revision', revision: rev1.derivation.revision }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: eq }));
    if (!(hp1.receipt instanceof CompletedObservationReceipt) || !(hp1.receipt.coverage instanceof ContinuedCoverage)) {
      throw new Error('expected continued page');
    }
    const hpBad = await drain(await histExec.read({
      target: { kind: 'revision', revision: rev2.derivation.revision },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: eq, continuation: hp1.receipt.coverage.continuation,
    }));
    expect(hpBad.receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });

    // Probe 5 (F-10): alice mints alice:300 (page 1), commits empty-context property-only tip, bob references alice:200 (page 0).
    const r5p = await createRepo();
    await appendPatch(r5p, new Patch({ writer: 'alice', lamport: 1, context: {}, ops: [new NodeAdd('n1', new Dot('alice', 300))] }));
    await appendPatch(r5p, new Patch({ writer: 'alice', lamport: 2, context: {}, ops: [new NodePropSet('n1', 'k', 'prop')] }));
    await new ConeIngest({ store: r5p.store, feed: r5p.feed, scope: new LaneConeScope(LANE) }).advance();
    await appendPatch(r5p, new Patch({ writer: 'bob', lamport: 3, context: { alice: 200, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const exec5p = new ConeReadExecutor({
      graph: LANE, access: accessOf(GRANT), cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: r5p.store, feed: r5p.feed }),
    });
    expect((await drain(await exec5p.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('b1') }))).receipt)
      .toMatchObject({ status: 'completed' });
  }, CASE_TIMEOUT_MS);
});
