import { describe, expect, it, vi } from 'vitest';
import NodeQuestion from '../../../../../../src/domain/api/NodeQuestion.ts';
import ObserverIdentity from '../../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticObservation from '../../../../../../src/domain/api/OpticObservation.ts';
import PageSize from '../../../../../../src/domain/api/PageSize.ts';
import Purpose from '../../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../../src/domain/api/ReadBudget.ts';
import TraversalAperture from '../../../../../../src/domain/api/TraversalAperture.ts';
import TraversalQuestion from '../../../../../../src/domain/api/TraversalQuestion.ts';
import WarpAccessDenied from '../../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../../src/domain/api/WarpReadGrant.ts';
import WarpTraversalReadGrant from '../../../../../../src/domain/api/WarpTraversalReadGrant.ts';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../../../../src/domain/errors/RecoveryBudgetError.ts';
import AttachmentKey from '../../../../../../src/domain/graph/AttachmentKey.ts';
import NodeRecord from '../../../../../../src/domain/graph/NodeRecord.ts';
import GraphIdentity from '../../../../../../src/domain/graph/reference/GraphIdentity.ts';
import OwnedReferenceActivation from '../../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import CapturedConeBasis from '../../../../../../src/domain/services/cone/CapturedConeBasis.ts';
import ConeBasisHead from '../../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeIngest from '../../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeLaneBasis from '../../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeObstruction from '../../../../../../src/domain/services/cone/ConeObstruction.ts';
import ConeOwnedReferenceObstruction from '../../../../../../src/domain/services/cone/ConeOwnedReferenceObstruction.ts';
import ConeTipSource from '../../../../../../src/domain/services/cone/ConeTipSource.ts';
import ConeWriterDivergedObstruction from '../../../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import LaneConeScope from '../../../../../../src/domain/services/cone/LaneConeScope.ts';
import CapturedWorldlineAcquirer from '../../../../../../src/domain/services/cone/recovery/CapturedWorldlineAcquirer.ts';
import { E_DERIVATION_CAUSAL_GAP } from '../../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import {
  E_DERIVATION_DOT_MISSING_EVIDENCE,
  E_DERIVATION_DOT_REFUTED,
} from '../../../../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import ReferenceAdmissionPolicy from '../../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import ConeReadExecutor from '../../../../../../src/domain/services/read/ConeReadExecutor.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../../src/domain/types/ops/NodeRemove.ts';
import ReferenceAttach from '../../../../../../src/domain/types/ops/ReferenceAttach.ts';
import NodeCryptoAdapter from '../../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import WarpAccessPort from '../../../../../../src/ports/WarpAccessPort.ts';
import { owned } from '../../../../../helpers/graphReferenceFixtures.ts';
import InMemoryConeRecordStore from '../../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';
const CRYPTO = new NodeCryptoAdapter();
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);
const APERTURE = TraversalAperture.of({ origin: 'n1', maxDepth: 1 });
const GRANT = new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 16, bytes: 8192, work: 16 }) });
const TRAV_GRANT = new WarpTraversalReadGrant({ authority: 'reader', budget: GRANT.budget, aperture: APERTURE });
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

function accessOf(decision: WarpReadGrant | WarpTraversalReadGrant): WarpAccessPort {
  return new (class extends WarpAccessPort {
    override authorizeRead() { return Promise.resolve(decision); }
    override authorizeWrite() { return Promise.resolve(new WarpAccessDenied('read-only')); }
  })();
}

async function drain(obs: OpticObservation) {
  const answers = await Array.fromAsync(obs);
  return { answers, receipt: await obs.receipt };
}

describe('CapturedWorldlineAcquirer & Round 7 probes (M-A-1, M-A-2, M-A-3)', () => {
  it('M-A-1: worldline TraversalQuestion over causally gapped history fails closed without publishing or poisoning NodeQuestion', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 2, bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));

    const cone = ConeLaneBasis.ofLane({ lane: LANE, store, feed });
    const travExec = new ConeReadExecutor({
      graph: LANE, access: accessOf(TRAV_GRANT), cone: async () => cone,
      captureTraversal: async () => await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: null, tips: await feed.writerTips(LANE) }),
    });
    expect((await drain(await travExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(APERTURE, PageSize.of(2)),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_DERIVATION_CAUSAL_GAP, records: 0, bytes: 0 });
    expect(await store.readBasis(ConeBasisHead.forLane(LANE))).toBeNull();

    // Subsequent NodeQuestion is NOT poisoned (still fails closed with E_DERIVATION_CAUSAL_GAP).
    const nodeExec = new ConeReadExecutor({
      graph: LANE, access: accessOf(GRANT), cone: async () => cone, acquisitionGuard: { maxAttempts: 2 },
    });
    expect((await drain(await nodeExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1'),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_DERIVATION_CAUSAL_GAP, records: 0, bytes: 0 });
  });

  it('M-A-2: worldline TraversalQuestion over refuted-dot or missing-evidence history fails closed without publishing or poisoning NodeQuestion', async () => {
    // 1. Positively refuted dot (seed === null AND warm seed !== null).
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 2 }, ops: [new NodeAdd('n1', new Dot('alice', 2))] }));
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 2, bob: 1 }, ops: [new NodeRemove('n1', ['alice:1'])] }));

    const cone = ConeLaneBasis.ofLane({ lane: LANE, store, feed });
    const travExec = new ConeReadExecutor({
      graph: LANE, access: accessOf(TRAV_GRANT), cone: async () => cone,
      captureTraversal: async () => await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: null, tips: await feed.writerTips(LANE) }),
    });
    expect((await drain(await travExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(APERTURE, PageSize.of(2)),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_DERIVATION_DOT_REFUTED, records: 0, bytes: 0 });
    expect(await store.readBasis(ConeBasisHead.forLane(LANE))).toBeNull();

    const nodeExec = new ConeReadExecutor({ graph: LANE, access: accessOf(GRANT), cone: async () => cone });
    expect((await drain(await nodeExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1'),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_DERIVATION_DOT_REFUTED, records: 0, bytes: 0 });

    // 2. Warm seed + positively refuted dot delta -> E_DERIVATION_DOT_REFUTED, cone/head unchanged!
    const seedStore = new InMemoryConeRecordStore();
    const seedFeed = new MemoryConeFeed(LANE);
    pushPatch(seedFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 2 }, ops: [new NodeAdd('n1', new Dot('alice', 2))] }));
    await new ConeIngest({ store: seedStore, feed: seedFeed, scope: new LaneConeScope(LANE) }).advance();
    const initialHead = await seedStore.readBasis(ConeBasisHead.forLane(LANE));
    if (initialHead === null) { throw new Error('expected initial head'); }
    pushPatch(seedFeed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 2, bob: 1 }, ops: [new NodeRemove('n1', ['alice:1'])] }));
    const seedCap = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: initialHead.revision, tips: await seedFeed.writerTips(LANE) });
    await expect(ConeLaneBasis.ofLane({ lane: LANE, store: seedStore, feed: seedFeed }).advanceCaptured(seedCap))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });
    expect((await seedStore.readBasis(ConeBasisHead.forLane(LANE)))?.revision).toBe(initialHead.revision);

    // 3. Missing dot evidence (causalClosure closed, unresolved dot beyond covered clock) -> E_DERIVATION_DOT_MISSING_EVIDENCE.
    const missStore = new InMemoryConeRecordStore();
    const missFeed = new MemoryConeFeed(LANE);
    pushPatch(missFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    pushPatch(missFeed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 }, ops: [new NodeRemove('n1', ['alice:2'])] }));
    const missCap = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: null, tips: await missFeed.writerTips(LANE) });
    await expect(ConeLaneBasis.ofLane({ lane: LANE, store: missStore, feed: missFeed }).advanceCaptured(missCap))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_MISSING_EVIDENCE });
    expect(await missStore.readBasis(ConeBasisHead.forLane(LANE))).toBeNull();
  });

  it('M-A-3: worldline TraversalQuestion and storedCapture enforce AcquisitionAndExtensionGuard budgets without publishing cone/head', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('n2', new Dot('alice', 2))] }));
    const cone = ConeLaneBasis.ofLane({ lane: LANE, store, feed });
    const capture = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: null, tips: await feed.writerTips(LANE) });

    // Ref scan limit exceeded.
    const refGuardExec = new ConeReadExecutor({
      graph: LANE, access: accessOf(TRAV_GRANT), cone: async () => cone,
      captureTraversal: async () => capture, acquisitionGuard: { maxRefEntriesScanned: 0 },
    });
    expect((await drain(await refGuardExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(APERTURE, PageSize.of(2)),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_RECOVERY_BUDGET_EXHAUSTED, records: 0, bytes: 0 });
    expect(await store.readBasis(ConeBasisHead.forLane(LANE))).toBeNull();

    // Patch decode limit exceeded on TraversalQuestion and storedCapture.
    const decodeGuardExec = new ConeReadExecutor({
      graph: LANE, access: accessOf(TRAV_GRANT), cone: async () => cone,
      captureTraversal: async () => capture, acquisitionGuard: { maxPatchDecodes: 1 },
    });
    expect((await drain(await decodeGuardExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(APERTURE, PageSize.of(2)),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_RECOVERY_BUDGET_EXHAUSTED, records: 0, bytes: 0 });
    await expect(cone.storedCapture(capture, { maxPatchDecodes: 1 })).rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    expect(await store.readBasis(ConeBasisHead.forLane(LANE))).toBeNull();
  });

  it('covers empty capture, owned-reference marks, obstructions, non-rebuild rethrow, safe head promotion, and strand storedCapture', async () => {
    // 1. Empty capture (seed === null, tips.size === 0): acquire returns empty basis without writing head; acquireStored stores it.
    const emptyStore = new InMemoryConeRecordStore();
    const emptyFeed = new MemoryConeFeed(LANE);
    const emptyAcq = new CapturedWorldlineAcquirer({ lane: LANE, store: emptyStore, feed: emptyFeed });
    const emptyCap = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: null, tips: new Map() });
    const emptyBasis = await emptyAcq.acquire(emptyCap);
    expect(emptyBasis).not.toBeInstanceOf(ConeObstruction);
    expect(await emptyStore.readBasis(ConeBasisHead.forLane(LANE))).toBeNull();
    const storedEmpty = await emptyAcq.acquireStored(emptyCap);
    expect(storedEmpty).not.toBeInstanceOf(ConeObstruction);

    // 2. Owned-reference mark on seed: closed admission returns ConeOwnedReferenceObstruction; open admission succeeds & skips non-advancing head overwrite.
    const refStore = new InMemoryConeRecordStore();
    const refFeed = new MemoryConeFeed(LANE);
    pushPatch(refFeed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [
        new NodeAdd('n1', new Dot('alice', 1)),
        new ReferenceAttach({
          graph: new GraphIdentity(LANE), owner: NodeRecord.fromLegacyNodeId('n1'),
          slot: new AttachmentKey('child'), reference: owned('team/child'),
          observed: ['alice:1'], dots: [new Dot('alice', 2)],
        }),
      ],
    }));
    await new ConeIngest({ store: refStore, feed: refFeed, scope: new LaneConeScope(LANE), admission: OPEN_ADMISSION }).advance();
    const refHead = await refStore.readBasis(ConeBasisHead.forLane(LANE));
    if (refHead === null) { throw new Error('expected refHead'); }
    const refCap = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: refHead.revision, tips: await refFeed.writerTips(LANE) });

    const closedAcq = new CapturedWorldlineAcquirer({ lane: LANE, store: refStore, feed: refFeed });
    expect(await closedAcq.acquire(refCap)).toBeInstanceOf(ConeOwnedReferenceObstruction);

    const publishSpy = vi.spyOn(refStore, 'publishBasis');
    const openAcq = new CapturedWorldlineAcquirer({ lane: LANE, store: refStore, feed: refFeed, admission: OPEN_ADMISSION });
    const openStored = await openAcq.acquireStored(refCap);
    expect(openStored).not.toBeInstanceOf(ConeObstruction);
    // Same frontier as currentHead -> does not redundantly publish cone/head!
    expect(publishSpy).not.toHaveBeenCalled();

    // 3. Seeded fold obstruction, empty-start verification obstruction, and unexpected error rethrow.
    const obsStore = new InMemoryConeRecordStore();
    const obsFeed = new MemoryConeFeed(LANE);
    const oa1 = pushPatch(obsFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await new ConeIngest({ store: obsStore, feed: obsFeed, scope: new LaneConeScope(LANE) }).advance();
    const obsHead = await obsStore.readBasis(ConeBasisHead.forLane(LANE));
    if (obsHead === null) { throw new Error('expected obsHead'); }
    const oa2 = pushPatch(obsFeed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('n2', new Dot('alice', 2))] }));
    const obsCapSeed = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: obsHead.revision, tips: new Map([['alice', oa2.sha]]) });
    const obsCapEmpty = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: null, tips: new Map([['alice', oa2.sha]]) });
    const obsAcq = new CapturedWorldlineAcquirer({ lane: LANE, store: obsStore, feed: obsFeed });

    vi.spyOn(obsFeed, 'patchesAfter').mockResolvedValueOnce(
      new ConeWriterDivergedObstruction({ writerId: 'alice', foldedSha: oa1.sha, tipSha: oa2.sha }),
    );
    expect(await obsAcq.acquire(obsCapSeed)).toBeInstanceOf(ConeWriterDivergedObstruction);

    vi.spyOn(obsFeed, 'patchesAfter').mockResolvedValueOnce(
      new ConeWriterDivergedObstruction({ writerId: 'alice', foldedSha: null, tipSha: oa2.sha }),
    );
    expect(await obsAcq.acquireStored(obsCapEmpty)).toBeInstanceOf(ConeWriterDivergedObstruction);

    vi.spyOn(obsFeed, 'patchesAfter').mockRejectedValueOnce(new ConeRecordError('corrupt', { code: 'E_CONE_RECORD_CORRUPT' }));
    await expect(obsAcq.acquire(obsCapEmpty)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });

    // 4. Non-worldline strand storedCapture covers both obstruction and stored basis paths on ConeLaneBasis.
    const strandId = 'a'.repeat(64);
    const strandBase = ConeLaneBasis.ofStrandBase({ store: obsStore, feed: obsFeed, lane: LANE, strandId, baseFrontier: new Map([['alice', oa1.sha]]) });
    const strandCone = ConeLaneBasis.ofStrand({
      store: obsStore, feed: obsFeed, strandId, base: strandBase,
      tips: new (class extends ConeTipSource { override async tips() { return new Map([['alice', oa1.sha]]); } })(),
    });
    const strandCap = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: null, tips: new Map([['alice', oa1.sha]]) });
    expect(await strandCone.storedCapture(strandCap)).not.toBeInstanceOf(ConeObstruction);
    vi.spyOn(obsFeed, 'patchesAfter').mockResolvedValueOnce(
      new ConeWriterDivergedObstruction({ writerId: 'alice', foldedSha: null, tipSha: oa1.sha }),
    );
    expect(await strandCone.storedCapture(strandCap)).toBeInstanceOf(ConeWriterDivergedObstruction);
  });
});
