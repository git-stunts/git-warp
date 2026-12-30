import { assert, describe, expect, it, vi } from 'vitest';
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
import DerivedBasisRebuildRequiredError from '../../../../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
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
import { E_WRITER_REF_DELETED } from '../../../../../../src/domain/services/cone/ConeWriterDeletedObstruction.ts';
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
import NodePropSet from '../../../../../../src/domain/types/ops/NodePropSet.ts';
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
    const refusedSeed = await closedAcq.acquire(refCap);
    assert(refusedSeed instanceof ConeOwnedReferenceObstruction, 'the closed acquirer refuses the marked basis');
    expect(refusedSeed.describe()).toContain(`cone basis ${ConeBasisHead.forLane(LANE).ref()} holds owned graph reference facts`);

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
    vi.spyOn(obsFeed, 'visitPatchesAfter').mockResolvedValueOnce(
      new ConeWriterDivergedObstruction({ writerId: 'alice', foldedSha: null, tipSha: oa1.sha }),
    );
    expect(await strandCone.storedCapture(strandCap)).toBeInstanceOf(ConeWriterDivergedObstruction);
  });
});

describe('Round 8 Blind Pass R7 probes (R-22: M-B-1..M-B-3, pre-epoch head, concurrent advance, publish guard)', () => {
  it('M-B-1, M-B-2, M-B-3 & pre-epoch/marked head: validates live cone/head up front and refuses force-fork, deletion, and rollback', async () => {
    // M-B-1: cone/head at H1={alice: a2@L2}; alice force-forked from a1 to aFork@L3;
    // traversal with seedRevision=H0 AND seedRevision=null must fail closed with ConeWriterDivergedObstruction and keep cone/head at H1.
    const store1 = new InMemoryConeRecordStore();
    const feed1 = new MemoryConeFeed(LANE);
    const a1 = pushPatch(feed1, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await new ConeIngest({ store: store1, feed: feed1, scope: new LaneConeScope(LANE) }).advance();
    const h0 = await store1.readBasis(ConeBasisHead.forLane(LANE));
    if (h0 === null) { throw new Error('expected h0'); }
    const a2 = pushPatch(feed1, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('n2', new Dot('alice', 2))] }));
    await new ConeIngest({ store: store1, feed: feed1, scope: new LaneConeScope(LANE) }).advance();
    const h1 = await store1.readBasis(ConeBasisHead.forLane(LANE));
    if (h1 === null) { throw new Error('expected h1'); }
    const aFork = new PatchEntry({
      patch: new Patch({ writer: 'alice', lamport: 3, context: { alice: 1 }, ops: [new NodeAdd('nfork', new Dot('alice', 3))] }),
      sha: 'f'.repeat(40),
    });
    feed1.chains.set('alice', [a1, aFork]);
    const cone1 = ConeLaneBasis.ofLane({ lane: LANE, store: store1, feed: feed1 });
    const capH0 = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: h0.revision, tips: new Map([['alice', aFork.sha]]) });
    const capNull = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: null, tips: new Map([['alice', aFork.sha]]) });
    expect(await cone1.advanceCaptured(capH0)).toMatchObject({ writerId: 'alice', foldedSha: a2.sha, tipSha: aFork.sha });
    expect(await cone1.advanceCaptured(capNull)).toMatchObject({ writerId: 'alice', foldedSha: a2.sha, tipSha: aFork.sha });
    expect((await store1.readBasis(ConeBasisHead.forLane(LANE)))?.revision).toBe(h1.revision);

    // M-B-2: cone/head at {alice: a1, bob: b1}; delete bob; traversal with seedRevision: null, tips: {alice: a1} -> E_WRITER_REF_DELETED.
    const store2 = new InMemoryConeRecordStore();
    const feed2 = new MemoryConeFeed(LANE);
    const b2a = pushPatch(feed2, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    pushPatch(feed2, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));
    await new ConeIngest({ store: store2, feed: feed2, scope: new LaneConeScope(LANE) }).advance();
    feed2.chains.delete('bob');
    const cap2 = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: null, tips: new Map([['alice', b2a.sha]]) });
    expect(await ConeLaneBasis.ofLane({ lane: LANE, store: store2, feed: feed2 }).advanceCaptured(cap2))
      .toMatchObject({ code: E_WRITER_REF_DELETED, writerId: 'bob' });

    // M-B-3: cone/head at {alice: a2}; roll back alice to a1; traversal with seedRevision: null, tips: {alice: a1} -> ConeWriterDivergedObstruction.
    const store3 = new InMemoryConeRecordStore();
    const feed3 = new MemoryConeFeed(LANE);
    const b3a1 = pushPatch(feed3, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    const b3a2 = pushPatch(feed3, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('n2', new Dot('alice', 2))] }));
    await new ConeIngest({ store: store3, feed: feed3, scope: new LaneConeScope(LANE) }).advance();
    feed3.chains.set('alice', [b3a1]);
    const cap3 = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: null, tips: new Map([['alice', b3a1.sha]]) });
    expect(await ConeLaneBasis.ofLane({ lane: LANE, store: store3, feed: feed3 }).advanceCaptured(cap3))
      .toMatchObject({ writerId: 'alice', foldedSha: b3a2.sha, tipSha: b3a1.sha });

    // Pre-epoch cone/head with seedRevision: null throws DerivedBasisRebuildRequiredError BEFORE any writerTips/patchesAfter!
    const preStore = new InMemoryConeRecordStore();
    const preFeed = new MemoryConeFeed(LANE);
    vi.spyOn(preStore, 'readBasis').mockRejectedValueOnce(new DerivedBasisRebuildRequiredError('pre-epoch'));
    const tipsSpy = vi.spyOn(preFeed, 'writerTips');
    const patchesSpy = vi.spyOn(preFeed, 'patchesAfter');
    const visitSpy = vi.spyOn(preFeed, 'visitPatchesAfter');
    const preCap = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: null, tips: new Map() });
    await expect(new CapturedWorldlineAcquirer({ lane: LANE, store: preStore, feed: preFeed }).acquire(preCap))
      .rejects.toBeInstanceOf(DerivedBasisRebuildRequiredError);
    expect(tipsSpy).not.toHaveBeenCalled();
    expect(patchesSpy).not.toHaveBeenCalled();
    expect(visitSpy).not.toHaveBeenCalled();
  });

  it('allows legitimate concurrent fast-forward advance (seed <= tips < currentHead <= liveTips) and guards #publishBestEffort ancestry', async () => {
    // 1. Legitimate concurrent fast-forward advance: seed=H0(a1), tips={a2}, currentHead=H2(a3), liveTips={a3}.
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) }).advance();
    const h0 = await store.readBasis(ConeBasisHead.forLane(LANE));
    if (h0 === null) { throw new Error('expected h0'); }
    const a2 = pushPatch(feed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('n2', new Dot('alice', 2))] }));
    const a3 = pushPatch(feed, new Patch({ writer: 'alice', lamport: 3, context: { alice: 3 }, ops: [new NodeAdd('n3', new Dot('alice', 3))] }));
    await new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) }).advance();
    const h2 = await store.readBasis(ConeBasisHead.forLane(LANE));
    if (h2 === null) { throw new Error('expected h2'); }

    const cap = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: h0.revision, tips: new Map([['alice', a2.sha]]) });
    const acq = new CapturedWorldlineAcquirer({ lane: LANE, store, feed });
    const basis = await acq.acquire(cap);
    expect(basis).not.toBeInstanceOf(ConeObstruction);
    if (basis instanceof ConeObstruction) { throw new Error('expected basis'); }
    expect(basis.frontier.position('alice')?.sha).toBe(a2.sha);
    // cone/head MUST NOT regress from a3 back to a2!
    expect((await store.readBasis(ConeBasisHead.forLane(LANE)))?.basis.frontier.position('alice')?.sha).toBe(a3.sha);

    // 2. Owned-ref mark on live cone/head with seedRevision: null fails before replay.
    const markStore = new InMemoryConeRecordStore();
    const markFeed = new MemoryConeFeed(LANE);
    const ma1 = pushPatch(markFeed, new Patch({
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
    await new ConeIngest({ store: markStore, feed: markFeed, scope: new LaneConeScope(LANE), admission: OPEN_ADMISSION }).advance();
    const markHead = await markStore.readBasis(ConeBasisHead.forLane(LANE));
    if (markHead === null) { throw new Error('expected markHead'); }
    const markCap = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: null, tips: new Map([['alice', ma1.sha]]) });
    expect(await new CapturedWorldlineAcquirer({ lane: LANE, store: markStore, feed: markFeed }).acquire(markCap))
      .toBeInstanceOf(ConeOwnedReferenceObstruction);

    // 2b. Owned-ref mark on capture.seedRevision when cone/head is absent fails via #readValidatedSeed.
    vi.spyOn(markStore, 'readBasis').mockResolvedValueOnce(null);
    const seedMarkCap = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: markHead.revision, tips: new Map([['alice', ma1.sha]]) });
    expect(await new CapturedWorldlineAcquirer({ lane: LANE, store: markStore, feed: markFeed }).acquire(seedMarkCap))
      .toBeInstanceOf(ConeOwnedReferenceObstruction);

    // 3. #publishBestEffort: promotes verified descendant of currentHead, and skips publication if final ancestry check detects divergence.
    const pubStore = new InMemoryConeRecordStore();
    const pubFeed = new MemoryConeFeed(LANE);
    const pa1 = pushPatch(pubFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await new ConeIngest({ store: pubStore, feed: pubFeed, scope: new LaneConeScope(LANE) }).advance();
    const ph0 = await pubStore.readBasis(ConeBasisHead.forLane(LANE));
    if (ph0 === null) { throw new Error('expected ph0'); }
    const pa2 = pushPatch(pubFeed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('n2', new Dot('alice', 2))] }));
    const pubCap = await CapturedConeBasis.of(CRYPTO, LANE, { seedRevision: ph0.revision, tips: new Map([['alice', pa2.sha]]) });
    const pubAcq = new CapturedWorldlineAcquirer({ lane: LANE, store: pubStore, feed: pubFeed });

    // First verify defense-in-depth skip when #publishBestEffort ancestry check reports divergence.
    const publishSpy = vi.spyOn(pubStore, 'publishBasis');
    vi.spyOn(pubFeed, 'verifyAncestry')
      .mockResolvedValueOnce(null) // seed -> tips
      .mockResolvedValueOnce(null) // currentHead -> liveTips
      .mockResolvedValueOnce(new ConeWriterDivergedObstruction({ writerId: 'alice', foldedSha: pa1.sha, tipSha: pa2.sha })); // #publishBestEffort
    expect(await pubAcq.acquire(pubCap)).not.toBeInstanceOf(ConeObstruction);
    expect(publishSpy).not.toHaveBeenCalled();

    // Next verify genuine fast-forward descendant promotes cone/head from pa1 to pa2.
    vi.restoreAllMocks();
    expect(await pubAcq.acquire(pubCap)).not.toBeInstanceOf(ConeObstruction);
    expect((await pubStore.readBasis(ConeBasisHead.forLane(LANE)))?.basis.frontier.position('alice')?.sha).toBe(pa2.sha);

    // 4. Thread #4: CapturedWorldlineAcquirer threads guard.chargeBaseHistoryWalk into legacy base-history walk.
    const wStore = new InMemoryConeRecordStore();
    const wFeed = new MemoryConeFeed(LANE);
    pushPatch(wFeed, new Patch({ writer: 'bob', lamport: 5, context: {}, ops: [new NodePropSet('n1', 'k', 'v1')] }));
    pushPatch(wFeed, new Patch({ writer: 'bob', lamport: 6, context: {}, ops: [new NodePropSet('n1', 'k', 'v2')] }));
    await new ConeIngest({ store: wStore, feed: wFeed, scope: new LaneConeScope(LANE) }).advance();
    const wh0 = await wStore.readBasis(ConeBasisHead.forLane(LANE));
    if (wh0 === null) { throw new Error('expected wh0'); }
    const wc1 = pushPatch(wFeed, new Patch({ writer: 'carol', lamport: 7, context: { bob: 5 }, ops: [new NodePropSet('n1', 'c', '1')] }));
    const wBobSha = wh0.basis.frontier.position('bob')?.sha ?? '';
    const wCap = await CapturedConeBasis.of(CRYPTO, LANE, {
      seedRevision: wh0.revision, tips: new Map([['bob', wBobSha], ['carol', wc1.sha]]),
    });
    await expect(new CapturedWorldlineAcquirer({ lane: LANE, store: wStore, feed: wFeed })
      .acquire(wCap, { maxBaseHistoryWalkEntries: 1 }))
      .rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
  });
});
