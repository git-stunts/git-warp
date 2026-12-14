import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ContentAddressableStore from '@git-stunts/git-cas';
import Plumbing from '@git-stunts/plumbing';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
import PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import { E_INVALID_WRITER_REF_NAMESPACE } from '../../../src/domain/errors/InvalidWriterRefNamespaceError.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../src/domain/errors/RecoveryBudgetError.ts';
import SyncError from '../../../src/domain/errors/SyncError.ts';
import CapturedConeBasis from '../../../src/domain/services/cone/CapturedConeBasis.ts';
import ConeBasisHead from '../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeIngest from '../../../src/domain/services/cone/ConeIngest.ts';
import ConeLaneBasis from '../../../src/domain/services/cone/ConeLaneBasis.ts';
import { E_WRITER_REF_DELETED } from '../../../src/domain/services/cone/ConeWriterDeletedObstruction.ts';
import LaneConeScope from '../../../src/domain/services/cone/LaneConeScope.ts';
import { E_DERIVATION_CAUSAL_GAP } from '../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import { E_DERIVATION_DOT_REFUTED } from '../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import ConeReadExecutor from '../../../src/domain/services/read/ConeReadExecutor.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../src/domain/types/ops/NodeRemove.ts';
import { buildStrandRef, buildStrandWritersPrefix, buildWriterRef } from '../../../src/domain/utils/RefLayout.ts';
import captureGitStrandTraversal from '../../../src/infrastructure/adapters/captureGitStrandTraversal.ts';
import { CborPatchJournalAdapter } from '../../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import GitCasAssetStorageAdapter from '../../../src/infrastructure/adapters/GitCasAssetStorageAdapter.ts';
import GitConePatchFeedAdapter from '../../../src/infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter from '../../../src/infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitStrandConeTips from '../../../src/infrastructure/adapters/GitStrandConeTips.ts';
import openGitStrandReadBasis from '../../../src/infrastructure/adapters/GitStrandReadBasis.ts';
import GitTimelineHistoryAdapter from '../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import StrandStorePort from '../../../src/ports/StrandStorePort.ts';
import NodeCryptoAdapter from '../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import SubstrateVersionGate from '../../../src/infrastructure/adapters/SubstrateVersionGate.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import codec from '../../../src/infrastructure/codecs/CborCodec.ts';
import WarpAccessPort from '../../../src/ports/WarpAccessPort.ts';
import SeededRandomPort from '../../helpers/SeededRandomPort.ts';

const LANE = 'events';
const CASE_TIMEOUT_MS = 120_000;
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);
const GRANT = new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 16, bytes: 8192, work: 16 }) });

type RepoFixture = Readonly<{
  readonly history: GitTimelineHistoryAdapter;
  readonly store: GitConeRecordStoreAdapter;
  readonly feed: GitConePatchFeedAdapter;
  readonly journal: CborPatchJournalAdapter;
  readonly close: () => Promise<void>;
}>;

const openRepos: RepoFixture[] = [];

afterEach(async () => {
  for (const repo of openRepos.splice(0)) {
    await repo.close();
  }
});

async function createRepo(): Promise<RepoFixture> {
  const directory = await mkdtemp(join(tmpdir(), 'git-warp-slice6-r5-'));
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
  const feed = new GitConePatchFeedAdapter({ history, journal, commitMessageCodec: DEFAULT_COMMIT_MESSAGE_CODEC });
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) { return; }
    closed = true;
    try { await history.close(); } finally { await rm(directory, { recursive: true, force: true }); }
  };
  const repo: RepoFixture = Object.freeze({ history, store, feed, journal, close });
  openRepos.push(repo);
  return repo;
}

async function appendPatch(repo: RepoFixture, patch: Patch): Promise<PatchEntry> {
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

function accessOf(decision: WarpReadGrant | WarpTraversalReadGrant): WarpAccessPort {
  return new (class extends WarpAccessPort {
    override authorizeRead() { return Promise.resolve(decision); }
    override authorizeWrite() { return Promise.resolve(new WarpAccessDenied('read-only')); }
  })();
}

async function drain(observation: OpticObservation) {
  const answers = await Array.fromAsync(observation);
  const receipt = await observation.receipt;
  return { answers, receipt };
}

describe('Real-Git Round 5 rollback & strand traversal capture hardening (#1484 R-14 / R-15)', () => {
  it('M-A-1c: refuses real git update-ref rollback on non-adopted cone/head produced by incomparable cachedSeed vs cone/head', async () => {
    const repo = await createRepo();
    const a1 = await appendPatch(repo, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const a2 = await appendPatch(repo, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
    const coneA = ConeLaneBasis.ofLane({ lane: LANE, store: repo.store, feed: repo.feed });
    const execA = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => coneA });

    // Read 1 caches #cachedSeed = {alice: a2} on coneA.
    expect((await drain(await execA.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('a2') }))).receipt)
      .toMatchObject({ status: 'completed' });

    // Second clone advances cone/head to incomparable {alice: a1, bob: b2}.
    const b1 = await appendPatch(repo, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const b2 = await appendPatch(repo, new Patch({ writer: 'bob', lamport: 2, context: { bob: 2 }, ops: [new NodeAdd('b2', new Dot('bob', 2))] }));
    await repo.history.updateRef(buildWriterRef(LANE, 'alice'), a1.sha);
    await repo.history.deleteRef(ConeBasisHead.forLane(LANE).ref());
    const conePeer = ConeLaneBasis.ofLane({ lane: LANE, store: repo.store, feed: repo.feed });
    await conePeer.advance();
    const peerHead = await repo.store.readBasis(ConeBasisHead.forLane(LANE));
    expect(peerHead?.basis.frontier.position('alice')?.sha).toBe(a1.sha);
    expect(peerHead?.basis.frontier.position('bob')?.sha).toBe(b2.sha);

    // Restore alice to a2 and roll bob back b2 -> b1 via real git update-ref!
    await repo.history.updateRef(buildWriterRef(LANE, 'alice'), a2.sha);
    await repo.history.updateRef(buildWriterRef(LANE, 'bob'), b1.sha);

    // coneA holds #cachedSeed = {alice: a2}; disk cone/head holds {alice: a1, bob: b2}; live refs hold {alice: a2, bob: b1}.
    const failed = await drain(await execA.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('a2') }));
    expect(failed.receipt).toMatchObject({ status: 'failed', cause: 'cone_writer_diverged', records: 0, bytes: 0 });
    expect((await repo.store.readBasis(ConeBasisHead.forLane(LANE)))?.revision).toBe(peerHead?.revision);
  }, CASE_TIMEOUT_MS);

  it('M-A-2: real-Git strand traversal capture rejects malformed strand writer ref with E_INVALID_WRITER_REF_NAMESPACE', async () => {
    const repo = await createRepo();
    const a1 = await appendPatch(repo, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const strandId = 'b'.repeat(64);
    await repo.history.updateRef(buildStrandRef(LANE, strandId), a1.sha);
    await repo.history.updateRef(`${buildStrandWritersPrefix(LANE, strandId)}nested/bad`, a1.sha);

    const aperture = TraversalAperture.of({ origin: 'a1', maxDepth: 1 });
    const travGrant = new WarpTraversalReadGrant({ authority: 'reader', budget: GRANT.budget, aperture });
    const executor = new ConeReadExecutor({
      graph: LANE,
      strandId,
      access: accessOf(travGrant),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: repo.store, feed: repo.feed }),
      captureTraversal: () => captureGitStrandTraversal({
        graph: LANE,
        strandId,
        history: repo.history,
        crypto: new NodeCryptoAdapter(),
        openCone: async () => { throw new Error('must not open cone on malformed ref'); },
      }),
    });
    const res = await drain(await executor.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(2)),
    }));
    expect(res.receipt).toMatchObject({ status: 'failed', cause: E_INVALID_WRITER_REF_NAMESPACE, records: 0, bytes: 0 });
  }, CASE_TIMEOUT_MS);

  it('graduates real-Git Round 6 probes (M-A-1a/1b cross-attempt rollback & fork, M-A-2 merge SyncError, M-A-3 traversal rollback)', async () => {
    // M-A-1a: T_2^(1) observes a2, then real git update-ref rolls alice back a2 -> a1 before T_1^(2) -> cone_writer_diverged.
    const r1a = await createRepo();
    const a1 = await appendPatch(r1a, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const origTips1a = r1a.feed.writerTips.bind(r1a.feed);
    let scans1a = 0;
    vi.spyOn(r1a.feed, 'writerTips').mockImplementation(async (lane) => {
      scans1a += 1;
      if (scans1a === 2) {
        await appendPatch(r1a, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
      } else if (scans1a === 3) {
        await r1a.history.updateRef(buildWriterRef(LANE, 'alice'), a1.sha);
      }
      return await origTips1a(lane);
    });
    const exec1a = new ConeReadExecutor({
      graph: LANE, access: accessOf(GRANT),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: r1a.store, feed: r1a.feed }),
    });
    expect((await drain(await exec1a.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('a1') }))).receipt)
      .toMatchObject({ status: 'failed', cause: 'cone_writer_diverged', records: 0, bytes: 0 });

    // M-A-1b: T_2^(1) observes a2, then real git update-ref force-forks alice to a2_fork before T_1^(2) -> cone_writer_diverged.
    const r1b = await createRepo();
    const ba1 = await appendPatch(r1b, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const origTips1b = r1b.feed.writerTips.bind(r1b.feed);
    let scans1b = 0;
    vi.spyOn(r1b.feed, 'writerTips').mockImplementation(async (lane) => {
      scans1b += 1;
      if (scans1b === 2) {
        await appendPatch(r1b, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
      } else if (scans1b === 3) {
        await r1b.history.updateRef(buildWriterRef(LANE, 'alice'), ba1.sha);
        await appendPatch(r1b, new Patch({ writer: 'alice', lamport: 3, context: { alice: 1 }, ops: [new NodeAdd('afork', new Dot('alice', 3))] }));
      }
      return await origTips1b(lane);
    });
    const exec1b = new ConeReadExecutor({
      graph: LANE, access: accessOf(GRANT),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: r1b.store, feed: r1b.feed }),
    });
    expect((await drain(await exec1b.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('a1') }))).receipt)
      .toMatchObject({ status: 'failed', cause: 'cone_writer_diverged', records: 0, bytes: 0 });

    // M-A-2: real-Git 2-parent merge commit in writer chain throws SyncError('E_SYNC_PATCH_HISTORY') from verifyAncestry identically to patchesAfter.
    const r2 = await createRepo();
    const ma1 = await appendPatch(r2, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const mb1 = await appendPatch(r2, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const mergeMessage = (await r2.history.getNodeInfo(ma1.sha)).message;
    const mergeSha = await r2.history.commitNode({ message: mergeMessage, parents: [ma1.sha, mb1.sha] });
    await expect(r2.feed.verifyAncestry(LANE, 'alice', { fromSha: ma1.sha, toSha: mergeSha }))
      .rejects.toSatisfy((err) => err instanceof SyncError && err.code === 'E_SYNC_PATCH_HISTORY');
    await expect(r2.feed.patchesAfter(LANE, 'alice', { fromSha: ma1.sha, toSha: mergeSha }))
      .rejects.toSatisfy((err) => err instanceof SyncError && err.code === 'E_SYNC_PATCH_HISTORY');

    // M-A-3: worldline traversal rollback (a2 -> a1) between captureTraversal and advanceCaptured fails with cone_writer_diverged and does NOT publish a2 to cone/head.
    const r3 = await createRepo();
    const ta1 = await appendPatch(r3, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const ta2 = await appendPatch(r3, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
    const capture3 = await CapturedConeBasis.of(new NodeCryptoAdapter(), LANE, {
      seedRevision: null,
      tips: new Map([['alice', ta2.sha]]),
    });
    await r3.history.updateRef(buildWriterRef(LANE, 'alice'), ta1.sha);
    const aperture3 = TraversalAperture.of({ origin: 'a1', maxDepth: 1 });
    const travGrant3 = new WarpTraversalReadGrant({ authority: 'reader', budget: GRANT.budget, aperture: aperture3 });
    const exec3 = new ConeReadExecutor({
      graph: LANE, access: accessOf(travGrant3),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: r3.store, feed: r3.feed }),
      captureTraversal: async () => capture3,
    });
    expect((await drain(await exec3.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture3, PageSize.of(2)),
    }))).receipt).toMatchObject({ status: 'failed', cause: 'cone_writer_diverged', records: 0, bytes: 0 });
    expect(await r3.store.readBasis(ConeBasisHead.forLane(LANE))).toBeNull();
  }, CASE_TIMEOUT_MS);

  it('graduates real-Git Round 7 probes (M-A-1 causal gap, M-A-2 refuted dot, M-A-3 guard budget on worldline TraversalQuestion)', async () => {
    const crypto = new NodeCryptoAdapter();
    const aperture = TraversalAperture.of({ origin: 'n1', maxDepth: 1 });
    const travGrant = new WarpTraversalReadGrant({ authority: 'reader', budget: GRANT.budget, aperture });

    // M-A-1: Worldline TraversalQuestion over causally gapped history fails closed without publishing cone/head or poisoning NodeQuestion.
    const r1 = await createRepo();
    await appendPatch(r1, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await appendPatch(r1, new Patch({ writer: 'bob', lamport: 2, context: { alice: 2, bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));
    const cone1 = ConeLaneBasis.ofLane({ lane: LANE, store: r1.store, feed: r1.feed });
    const trav1 = new ConeReadExecutor({
      graph: LANE, access: accessOf(travGrant), cone: async () => cone1,
      captureTraversal: async () => await CapturedConeBasis.of(crypto, LANE, { seedRevision: null, tips: await r1.feed.writerTips(LANE) }),
    });
    expect((await drain(await trav1.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(2)),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_DERIVATION_CAUSAL_GAP, records: 0, bytes: 0 });
    expect(await r1.store.readBasis(ConeBasisHead.forLane(LANE))).toBeNull();
    const node1 = new ConeReadExecutor({
      graph: LANE, access: accessOf(GRANT), cone: async () => cone1, acquisitionGuard: { maxAttempts: 2 },
    });
    expect((await drain(await node1.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1') }))).receipt)
      .toMatchObject({ status: 'failed', cause: E_DERIVATION_CAUSAL_GAP, records: 0, bytes: 0 });

    // M-A-2: Worldline TraversalQuestion over positively refuted dot fails closed without publishing cone/head or poisoning NodeQuestion.
    const r2 = await createRepo();
    await appendPatch(r2, new Patch({ writer: 'alice', lamport: 1, context: { alice: 2 }, ops: [new NodeAdd('n1', new Dot('alice', 2))] }));
    await appendPatch(r2, new Patch({ writer: 'bob', lamport: 2, context: { alice: 2, bob: 1 }, ops: [new NodeRemove('n1', ['alice:1'])] }));
    const cone2 = ConeLaneBasis.ofLane({ lane: LANE, store: r2.store, feed: r2.feed });
    const trav2 = new ConeReadExecutor({
      graph: LANE, access: accessOf(travGrant), cone: async () => cone2,
      captureTraversal: async () => await CapturedConeBasis.of(crypto, LANE, { seedRevision: null, tips: await r2.feed.writerTips(LANE) }),
    });
    expect((await drain(await trav2.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(2)),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_DERIVATION_DOT_REFUTED, records: 0, bytes: 0 });
    expect(await r2.store.readBasis(ConeBasisHead.forLane(LANE))).toBeNull();
    const node2 = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => cone2 });
    expect((await drain(await node2.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1') }))).receipt)
      .toMatchObject({ status: 'failed', cause: E_DERIVATION_DOT_REFUTED, records: 0, bytes: 0 });

    // M-A-3: Worldline TraversalQuestion enforces AcquisitionAndExtensionGuard maxPatchDecodes and leaves cone/head null.
    const r3 = await createRepo();
    await appendPatch(r3, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await appendPatch(r3, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('n2', new Dot('alice', 2))] }));
    const cone3 = ConeLaneBasis.ofLane({ lane: LANE, store: r3.store, feed: r3.feed });
    const trav3 = new ConeReadExecutor({
      graph: LANE, access: accessOf(travGrant), cone: async () => cone3,
      captureTraversal: async () => await CapturedConeBasis.of(crypto, LANE, { seedRevision: null, tips: await r3.feed.writerTips(LANE) }),
      acquisitionGuard: { maxPatchDecodes: 1 },
    });
    expect((await drain(await trav3.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(2)),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_RECOVERY_BUDGET_EXHAUSTED, records: 0, bytes: 0 });
    expect(await r3.store.readBasis(ConeBasisHead.forLane(LANE))).toBeNull();
  }, CASE_TIMEOUT_MS);

  it('graduates real-Git Round 8 probes (M-B-1 force-fork head guard, M-B-2 deletion, M-B-3 rollback, concurrent advance)', async () => {
    const crypto = new NodeCryptoAdapter();
    const aperture = TraversalAperture.of({ origin: 'n1', maxDepth: 1 });
    const travGrant = new WarpTraversalReadGrant({ authority: 'reader', budget: GRANT.budget, aperture });

    // M-B-1: cone/head at H1={alice: a2@L2}; alice force-forked from a1 to aFork@L3;
    // worldline TraversalQuestion with seedRevision=H0 AND seedRevision=null must fail closed (cone_writer_diverged),
    // must NOT overwrite cone/head, and subsequent NodeQuestion must still fail closed (cone_writer_diverged).
    const r1 = await createRepo();
    const a1 = await appendPatch(r1, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await new ConeIngest({ store: r1.store, feed: r1.feed, scope: new LaneConeScope(LANE) }).advance();
    const h0 = await r1.store.readBasis(ConeBasisHead.forLane(LANE));
    if (h0 === null) { throw new Error('expected h0'); }
    await appendPatch(r1, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('n2', new Dot('alice', 2))] }));
    await new ConeIngest({ store: r1.store, feed: r1.feed, scope: new LaneConeScope(LANE) }).advance();
    const h1 = await r1.store.readBasis(ConeBasisHead.forLane(LANE));
    if (h1 === null) { throw new Error('expected h1'); }
    await r1.history.updateRef(buildWriterRef(LANE, 'alice'), a1.sha);
    const aFork = await appendPatch(r1, new Patch({ writer: 'alice', lamport: 3, context: { alice: 1 }, ops: [new NodeAdd('nfork', new Dot('alice', 3))] }));
    const cone1 = ConeLaneBasis.ofLane({ lane: LANE, store: r1.store, feed: r1.feed });
    const capH0 = await CapturedConeBasis.of(crypto, LANE, { seedRevision: h0.revision, tips: new Map([['alice', aFork.sha]]) });
    const capNull = await CapturedConeBasis.of(crypto, LANE, { seedRevision: null, tips: new Map([['alice', aFork.sha]]) });
    for (const cap of [capH0, capNull]) {
      const trav = new ConeReadExecutor({
        graph: LANE, access: accessOf(travGrant), cone: async () => cone1, captureTraversal: async () => cap,
      });
      expect((await drain(await trav.read({
        observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(2)),
      }))).receipt).toMatchObject({ status: 'failed', cause: 'cone_writer_diverged', records: 0, bytes: 0 });
    }
    expect((await r1.store.readBasis(ConeBasisHead.forLane(LANE)))?.revision).toBe(h1.revision);
    const node1 = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => cone1 });
    expect((await drain(await node1.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1') }))).receipt)
      .toMatchObject({ status: 'failed', cause: 'cone_writer_diverged', records: 0, bytes: 0 });

    // Legitimate concurrent fast-forward advance: seed(a1) <= tips(a2) < currentHead(a3) <= liveTips(a3) traverses ONLY a2 without regressing cone/head.
    const rFf = await createRepo();
    await appendPatch(rFf, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await new ConeIngest({ store: rFf.store, feed: rFf.feed, scope: new LaneConeScope(LANE) }).advance();
    const ffH0 = await rFf.store.readBasis(ConeBasisHead.forLane(LANE));
    if (ffH0 === null) { throw new Error('expected ffH0'); }
    const ffA2 = await appendPatch(rFf, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 3 },
      ops: [new NodeAdd('n2', new Dot('alice', 2)), new EdgeAdd({ from: 'n1', to: 'n2', label: 'edge', dot: new Dot('alice', 3) })],
    }));
    const ffA3 = await appendPatch(rFf, new Patch({
      writer: 'alice', lamport: 3, context: { alice: 5 },
      ops: [new NodeAdd('n3', new Dot('alice', 4)), new EdgeAdd({ from: 'n1', to: 'n3', label: 'edge', dot: new Dot('alice', 5) })],
    }));
    await new ConeIngest({ store: rFf.store, feed: rFf.feed, scope: new LaneConeScope(LANE) }).advance();
    const ffCap = await CapturedConeBasis.of(crypto, LANE, { seedRevision: ffH0.revision, tips: new Map([['alice', ffA2.sha]]) });
    const ffTrav = new ConeReadExecutor({
      graph: LANE, access: accessOf(travGrant),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: rFf.store, feed: rFf.feed }),
      captureTraversal: async () => ffCap,
    });
    const ffRes = await drain(await ffTrav.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(4)),
    }));
    expect(ffRes.receipt).toMatchObject({ status: 'completed' });
    expect(ffRes.answers.map((ans) => ('to' in ans ? `${ans.from}>${ans.to}` : null))).toEqual(['n1>n2']);
    expect((await rFf.store.readBasis(ConeBasisHead.forLane(LANE)))?.basis.frontier.position('alice')?.sha).toBe(ffA3.sha);

    // M-B-2: cone/head at {alice, bob}; delete bob; worldline TraversalQuestion with seedRevision: null, tips: {alice} -> E_WRITER_REF_DELETED.
    const r2 = await createRepo();
    const b2a = await appendPatch(r2, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await appendPatch(r2, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));
    await new ConeIngest({ store: r2.store, feed: r2.feed, scope: new LaneConeScope(LANE) }).advance();
    await r2.history.deleteRef(buildWriterRef(LANE, 'bob'));
    const cone2 = ConeLaneBasis.ofLane({ lane: LANE, store: r2.store, feed: r2.feed });
    const trav2 = new ConeReadExecutor({
      graph: LANE, access: accessOf(travGrant), cone: async () => cone2,
      captureTraversal: async () => await CapturedConeBasis.of(crypto, LANE, { seedRevision: null, tips: new Map([['alice', b2a.sha]]) }),
    });
    expect((await drain(await trav2.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(2)),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_WRITER_REF_DELETED, records: 0, bytes: 0 });
    const node2 = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => cone2 });
    expect((await drain(await node2.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1') }))).receipt)
      .toMatchObject({ status: 'failed', cause: E_WRITER_REF_DELETED, records: 0, bytes: 0 });

    // M-B-3: cone/head at {alice: a2}; roll back alice to a1; worldline TraversalQuestion with seedRevision: null, tips: {alice: a1} -> cone_writer_diverged.
    const r3 = await createRepo();
    const b3a1 = await appendPatch(r3, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await appendPatch(r3, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('n2', new Dot('alice', 2))] }));
    await new ConeIngest({ store: r3.store, feed: r3.feed, scope: new LaneConeScope(LANE) }).advance();
    await r3.history.updateRef(buildWriterRef(LANE, 'alice'), b3a1.sha);
    const cone3 = ConeLaneBasis.ofLane({ lane: LANE, store: r3.store, feed: r3.feed });
    const trav3 = new ConeReadExecutor({
      graph: LANE, access: accessOf(travGrant), cone: async () => cone3,
      captureTraversal: async () => await CapturedConeBasis.of(crypto, LANE, { seedRevision: null, tips: new Map([['alice', b3a1.sha]]) }),
    });
    expect((await drain(await trav3.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(2)),
    }))).receipt).toMatchObject({ status: 'failed', cause: 'cone_writer_diverged', records: 0, bytes: 0 });
    const node3 = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => cone3 });
    expect((await drain(await node3.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1') }))).receipt)
      .toMatchObject({ status: 'failed', cause: 'cone_writer_diverged', records: 0, bytes: 0 });
  }, CASE_TIMEOUT_MS);

  it('graduates real-Git Round 14 strand metering, pin-excluded ref scan, and newest-first early-stop walk (#1484 R-30)', async () => {
    const repo = await createRepo();
    const a1 = await appendPatch(repo, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    const b1 = await appendPatch(repo, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));
    await appendPatch(repo, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('n3', new Dot('alice', 2))] }));
    const a3 = await appendPatch(repo, new Patch({ writer: 'alice', lamport: 3, context: { alice: 3 }, ops: [new NodeAdd('n4', new Dot('alice', 3))] }));

    // 1. GitConePatchFeedAdapter newestFirstUntil stops early without scanning full chain.
    const traversed: string[] = [];
    const stopped = await repo.feed.patchesAfter(LANE, 'alice', {
      fromSha: null, toSha: a3.sha,
      onBeforeTraverse: () => { traversed.push('hit'); },
      newestFirstUntil: (entry) => entry.patch.lamport === 2,
    });
    expect(traversed).toHaveLength(2);
    expect('entries' in stopped ? stopped.entries.map((e) => e.patch.lamport) : []).toEqual([2, 3]);

    // 2. GitStrandConeTips.sampleTips excludes pinned parent writers from scannedRefs.
    const strandId = 'e'.repeat(64);
    const tipSource = new GitStrandConeTips({
      graph: LANE, strandId, history: repo.history,
      readPinnedTips: async () => new Map([['alice', a1.sha], ['bob', b1.sha]]),
    });
    const sample = await tipSource.sampleTips();
    expect(sample.scannedRefs).toBe(0);
    expect(sample.ownedTips.size).toBe(0);
    expect(sample.tips.size).toBe(2);

    // 3. openGitStrandReadBasis meters cold strand seed construction under maxPatchDecodes and reuses warm seed with 0 decodes.
    const descriptorBytes = new TextEncoder().encode(JSON.stringify({
      schemaVersion: 2, strandId, name: 's1', graphName: LANE,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', owner: null, scope: null,
      genesis: { lane: LANE, creator: 'alice', name: 's1', base: '0'.repeat(64), occurrence: 1 },
      lease: { expiresAt: null },
      baseObservation: { coordinateVersion: 'frontier/v1', frontier: { alice: a1.sha, bob: b1.sha }, frontierDigest: '0'.repeat(64), checkpointSha: null, lamportCeiling: null },
      overlay: { overlayId: `@w.s1@s.${strandId}`, kind: 'patch-log', headPatchSha: null, patchCount: 0, writable: true },
      materialization: { cacheAuthority: 'derived' },
      braid: { readOverlays: [] },
    }));
    const descriptors = new (class extends StrandStorePort {
      override async readDescriptor(): Promise<Uint8Array | null> { return descriptorBytes; }
      override async readDescriptorRevision(): Promise<Uint8Array> { return descriptorBytes; }
      override async publishDescriptor(): Promise<never> { throw new Error('unused'); }
      override async listStrandIds(): Promise<string[]> { return []; }
      override async hasDescriptor(): Promise<boolean> { return true; }
      override async deleteDescriptor(): Promise<boolean> { return false; }
    })();
    const strandCone = openGitStrandReadBasis({
      graph: LANE, strandId, descriptors, history: repo.history, store: repo.store, feed: repo.feed,
    });
    await expect(strandCone.acquireCurrentObservation({ maxPatchDecodes: 1, maxRefEntriesScanned: 0 }))
      .rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    expect(await strandCone.acquireCurrentObservation({ maxPatchDecodes: 2, maxRefEntriesScanned: 0 }))
      .not.toMatchObject({ code: expect.any(String) });
    // Warm strand basis reuses stored basis with 0 patch decodes and 0 scanned refs.
    expect(await strandCone.acquireCurrentObservation({ maxPatchDecodes: 0, maxRefEntriesScanned: 0 }))
      .not.toMatchObject({ code: expect.any(String) });
  }, CASE_TIMEOUT_MS);
});
