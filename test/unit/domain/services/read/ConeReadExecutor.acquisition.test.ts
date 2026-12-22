import { describe, expect, it, vi } from 'vitest';
import CompletedObservationReceipt from '../../../../../src/domain/api/CompletedObservationReceipt.ts';
import ContentQuestion from '../../../../../src/domain/api/ContentQuestion.ts';
import ContinuedCoverage from '../../../../../src/domain/api/ContinuedCoverage.ts';
import Coordinate from '../../../../../src/domain/api/Coordinate.ts';
import EdgesAroundQuestion from '../../../../../src/domain/api/EdgesAroundQuestion.ts';
import EntityInventoryQuestion from '../../../../../src/domain/api/EntityInventoryQuestion.ts';
import NodePropertyQuestion from '../../../../../src/domain/api/NodePropertyQuestion.ts';
import NodeQuestion from '../../../../../src/domain/api/NodeQuestion.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import OpticContentReading from '../../../../../src/domain/api/OpticContentReading.ts';
import type OpticObservation from '../../../../../src/domain/api/OpticObservation.ts';
import PageContinuation from '../../../../../src/domain/api/PageContinuation.ts';
import PageSize from '../../../../../src/domain/api/PageSize.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadAccounting from '../../../../../src/domain/api/ReadAccounting.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import TraversalAperture from '../../../../../src/domain/api/TraversalAperture.ts';
import TraversalQuestion from '../../../../../src/domain/api/TraversalQuestion.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import WarpReadRequest from '../../../../../src/domain/api/WarpReadRequest.ts';
import WarpTraversalReadGrant from '../../../../../src/domain/api/WarpTraversalReadGrant.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeStoreUnavailableError from '../../../../../src/domain/errors/ConeStoreUnavailableError.ts';
import DerivedBasisRebuildRequiredError from '../../../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import { E_HISTORICAL_BASIS_UNAVAILABLE } from '../../../../../src/domain/errors/HistoricalBasisUnavailableError.ts';
import InvalidWriterRefNamespaceError, {
  E_INVALID_WRITER_REF_NAMESPACE,
} from '../../../../../src/domain/errors/InvalidWriterRefNamespaceError.ts';
import OpticQuestionError from '../../../../../src/domain/errors/OpticQuestionError.ts';
import PersistenceError from '../../../../../src/domain/errors/PersistenceError.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../../../src/domain/errors/RecoveryBudgetError.ts';
import CapturedConeBasis from '../../../../../src/domain/services/cone/CapturedConeBasis.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReader from '../../../../../src/domain/services/cone/ConeReader.ts';
import ConeTipSource from '../../../../../src/domain/services/cone/ConeTipSource.ts';
import { E_WRITER_REF_DELETED } from '../../../../../src/domain/services/cone/ConeWriterDeletedObstruction.ts';
import nodeCrypto from '../../../../../src/infrastructure/adapters/NodeCryptoSingleton.ts';
import { E_DERIVATION_CAUSAL_GAP } from '../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import { E_DERIVATION_DOT_REFUTED } from '../../../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import FrontierDerivationService from '../../../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import HistoricalBasisResolver from '../../../../../src/domain/services/cone/recovery/HistoricalBasisResolver.ts';
import WitnessedFrontierDerivation from '../../../../../src/domain/services/cone/recovery/WitnessedFrontierDerivation.ts';
import ObservationAttemptId from '../../../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationBindings from '../../../../../src/domain/services/custody/ObservationBindings.ts';
import ObservationBudget from '../../../../../src/domain/services/custody/ObservationBudget.ts';
import ObservationCoordinate from '../../../../../src/domain/services/custody/ObservationCoordinate.ts';
import ObservationDependencyClaim from '../../../../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationDigest from '../../../../../src/domain/services/custody/ObservationDigest.ts';
import ObservationPreparation from '../../../../../src/domain/services/custody/ObservationPreparation.ts';
import ObservationQuestion from '../../../../../src/domain/services/custody/ObservationQuestion.ts';
import ObservationRecord from '../../../../../src/domain/services/custody/ObservationRecord.ts';
import ObservationUnavailable from '../../../../../src/domain/services/custody/ObservationUnavailable.ts';
import ResolvedObservation from '../../../../../src/domain/services/custody/ResolvedObservation.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import HistoricalConeReadExecutor from '../../../../../src/domain/services/read/HistoricalConeReadExecutor.ts';
import PagerSession from '../../../../../src/domain/services/read/PagerSession.ts';
import type ReadPager from '../../../../../src/domain/services/read/ReadPager.ts';
import ReadPageSessions from '../../../../../src/domain/services/read/ReadPageSessions.ts';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import AttachmentKey from '../../../../../src/domain/graph/AttachmentKey.ts';
import NodeRecord from '../../../../../src/domain/graph/NodeRecord.ts';
import GraphIdentity from '../../../../../src/domain/graph/reference/GraphIdentity.ts';
import OwnedReferenceActivation from '../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import EdgeQuestion from '../../../../../src/domain/api/EdgeQuestion.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import ReferenceAttach from '../../../../../src/domain/types/ops/ReferenceAttach.ts';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { buildConeDerivationRef } from '../../../../../src/domain/utils/ConeRefLayout.ts';
import type LoggerPort from '../../../../../src/ports/LoggerPort.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { admissionPatch } from '../../../../helpers/entityAdmissionPatches.ts';
import { owned } from '../../../../helpers/graphReferenceFixtures.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);
const GRANT = new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 16, bytes: 8192, work: 16 }) });

function accessPort(decision: WarpReadGrant | WarpTraversalReadGrant | WarpAccessDenied): WarpAccessPort {
  return new (class extends WarpAccessPort {
    override authorizeRead(): Promise<WarpReadGrant | WarpTraversalReadGrant | WarpAccessDenied> {
      return Promise.resolve(decision);
    }
    override authorizeWrite(): Promise<WarpAccessDenied> {
      return Promise.resolve(new WarpAccessDenied('read-only'));
    }
  })();
}

function pushPatch(feed: MemoryConeFeed, patch: Patch): PatchEntry {
  const chain = feed.chains.get(patch.writer) ?? [];
  const seq = chain.length + 1 + feed.chains.size * 100;
  const sha = `${patch.writer.charCodeAt(0).toString(16)}${seq.toString(16).padStart(38, '0')}`;
  const entry = new PatchEntry({ patch, sha });
  chain.push(entry);
  feed.chains.set(patch.writer, chain);
  return entry;
}

async function drain(observation: OpticObservation) {
  const answers = await Array.fromAsync(observation);
  const receipt = await observation.receipt;
  return { answers, receipt };
}

describe('ConeReadExecutor current-read acquisition and noninterference (#1484)', () => {
  it('enforces pre-storage authorization with zero writerTips/store reads on denied requests', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('secret', new Dot('alice', 1))] }));
    const tipsSpy = vi.spyOn(feed, 'writerTips');
    const basisSpy = vi.spyOn(store, 'readBasis');
    const cone = ConeLaneBasis.ofLane({ lane: LANE, store, feed });

    const denied = new ConeReadExecutor({
      graph: LANE,
      access: accessPort(new WarpAccessDenied('forbidden')),
      cone: async () => cone,
    });
    const { answers, receipt } = await drain(await denied.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('secret'),
    }));
    expect(answers).toEqual([]);
    expect(receipt).toMatchObject({ status: 'refused', records: 0, bytes: 0 });
    expect(tipsSpy).not.toHaveBeenCalled();
    expect(basisSpy).not.toHaveBeenCalled();
  });

  it('preserves observer-relative noninterference across hidden concurrent writes and retries', async () => {
    // Baseline world: only visible node exists, clean 1-attempt read.
    const baseStore = new InMemoryConeRecordStore();
    const baseFeed = new MemoryConeFeed(LANE);
    pushPatch(baseFeed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('visible', new Dot('alice', 1)), new NodePropSet('visible', 'title', 'ok')],
    }));
    const baseCone = ConeLaneBasis.ofLane({ lane: LANE, store: baseStore, feed: baseFeed });
    const baseExecutor = new ConeReadExecutor({ graph: LANE, access: accessPort(GRANT), cone: async () => baseCone });
    const baseResult = await drain(await baseExecutor.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('visible', 'title'),
    }));

    // Paired world: hidden concurrent writers register between T_1 and T_2 forcing retries and delta extensions.
    const pairedStore = new InMemoryConeRecordStore();
    const pairedFeed = new MemoryConeFeed(LANE);
    const a1 = pushPatch(pairedFeed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('visible', new Dot('alice', 1)), new NodePropSet('visible', 'title', 'ok')],
    }));
    let scan = 0;
    let hiddenSha = '';
    vi.spyOn(pairedFeed, 'writerTips').mockImplementation(async () => {
      scan += 1;
      if (scan === 1) { return new Map([['alice', a1.sha]]); }
      if (scan === 2) {
        hiddenSha = pushPatch(pairedFeed, new Patch({
          writer: 'dave', lamport: 1, context: { dave: 1 },
          ops: [new NodeAdd('hidden', new Dot('dave', 1)), new NodePropSet('hidden', 'secret', 'x'.repeat(2000))],
        })).sha;
      }
      return new Map([['alice', a1.sha], ['dave', hiddenSha]]);
    });
    const pairedCone = ConeLaneBasis.ofLane({ lane: LANE, store: pairedStore, feed: pairedFeed });
    const pairedExecutor = new ConeReadExecutor({ graph: LANE, access: accessPort(GRANT), cone: async () => pairedCone });
    const pairedResult = await drain(await pairedExecutor.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('visible', 'title'),
    }));

    expect(scan).toBe(4);
    expect(pairedResult.answers).toEqual(baseResult.answers);
    expect(pairedResult.receipt).toMatchObject({
      status: 'completed',
      records: baseResult.receipt.records,
      bytes: baseResult.receipt.bytes,
    });
  });

  it('settles opaque FailedObservationReceipt with records: 0, bytes: 0 on namespace, writer-deletion, guard-exhaustion, causal-gap, and refuted-dot failures', async () => {
    const req = { observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1') };

    // 1. E_INVALID_WRITER_REF_NAMESPACE
    const nsFeed = new MemoryConeFeed(LANE);
    vi.spyOn(nsFeed, 'writerTips').mockRejectedValueOnce(new InvalidWriterRefNamespaceError(LANE, `refs/warp/${LANE}/writers/nested/bad`));
    const nsExec = new ConeReadExecutor({
      graph: LANE, access: accessPort(GRANT), cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: new InMemoryConeRecordStore(), feed: nsFeed }),
    });
    expect((await drain(await nsExec.read(req))).receipt).toMatchObject({
      status: 'failed', cause: E_INVALID_WRITER_REF_NAMESPACE, records: 0, bytes: 0,
    });

    // 2. E_WRITER_REF_DELETED
    const delFeed = new MemoryConeFeed(LANE);
    const a1 = pushPatch(delFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    let delScan = 0;
    vi.spyOn(delFeed, 'writerTips').mockImplementation(async () => (++delScan === 1 ? new Map([['alice', a1.sha]]) : new Map()));
    const delExec = new ConeReadExecutor({
      graph: LANE, access: accessPort(GRANT), cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: new InMemoryConeRecordStore(), feed: delFeed }),
    });
    expect((await drain(await delExec.read(req))).receipt).toMatchObject({
      status: 'failed', cause: E_WRITER_REF_DELETED, records: 0, bytes: 0,
    });

    // 3. E_RECOVERY_BUDGET_EXHAUSTED (cumulative acquisition guard)
    const budgetFeed = new MemoryConeFeed(LANE);
    pushPatch(budgetFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    pushPatch(budgetFeed, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));
    const budgetExec = new ConeReadExecutor({
      graph: LANE,
      access: accessPort(GRANT),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: new InMemoryConeRecordStore(), feed: budgetFeed }),
      acquisitionGuard: { maxPatchDecodes: 1 },
    });
    expect((await drain(await budgetExec.read(req))).receipt).toMatchObject({
      status: 'failed', cause: E_RECOVERY_BUDGET_EXHAUSTED, records: 0, bytes: 0,
    });

    // 4. E_DERIVATION_CAUSAL_GAP
    const gapFeed = new MemoryConeFeed(LANE);
    pushPatch(gapFeed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 }, ops: [new NodeAdd('n1', new Dot('bob', 1))] }));
    const gapExec = new ConeReadExecutor({
      graph: LANE,
      access: accessPort(GRANT),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: new InMemoryConeRecordStore(), feed: gapFeed }),
      acquisitionGuard: { maxAttempts: 2 },
    });
    expect((await drain(await gapExec.read(req))).receipt).toMatchObject({
      status: 'failed', cause: E_DERIVATION_CAUSAL_GAP, records: 0, bytes: 0,
    });

    // 5. E_DERIVATION_DOT_REFUTED
    const refFeed = new MemoryConeFeed(LANE);
    pushPatch(refFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 2 }, ops: [new NodeAdd('n1', new Dot('alice', 2))] }));
    pushPatch(refFeed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 2 }, ops: [new NodeRemove('n1', ['alice:1'])] }));
    const refExec = new ConeReadExecutor({
      graph: LANE,
      access: accessPort(GRANT),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: new InMemoryConeRecordStore(), feed: refFeed }),
    });
    expect((await drain(await refExec.read(req))).receipt).toMatchObject({
      status: 'failed', cause: E_DERIVATION_DOT_REFUTED, records: 0, bytes: 0,
    });

    // 6. Resumed traversal without captured revision identity fails with captured-traversal-basis-unavailable.
    const aperture = TraversalAperture.of({ origin: 'n1', maxDepth: 1 });
    const travReq = new WarpReadRequest({
      graph: LANE, observer: OBSERVER, purpose: PURPOSE, question: 'node.traverse/v1',
      subject: 'n1', key: null, aperture, budget: null,
    });
    const session = new PagerSession({
      request: travReq, budget: GRANT.budget, spent: ReadAccounting.NONE, cursor: 0,
      pager: { page: vi.fn<ReadPager<number>['page']>() },
    });
    const takeSpy = vi.spyOn(ReadPageSessions.prototype, 'take').mockReturnValueOnce(session);
    try {
      expect((await drain(await refExec.read({
        observer: OBSERVER, purpose: PURPOSE, budget: null,
        question: new TraversalQuestion(aperture, PageSize.of(1)),
        continuation: new PageContinuation(),
      }))).receipt).toMatchObject({ status: 'failed', cause: 'captured-traversal-basis-unavailable', records: 0, bytes: 0 });
    } finally {
      takeSpy.mockRestore();
    }

    // 7. M-A-5a & R-32: Denied traversal refuses with access-denied (zero namespace disclosure); granted settles E_INVALID_WRITER_REF_NAMESPACE without opening cone.
    const nsCone = vi.fn(async () => ConeLaneBasis.ofLane({ lane: LANE, store: new InMemoryConeRecordStore(), feed: new MemoryConeFeed(LANE) }));
    const nsCapture = async () => { throw new InvalidWriterRefNamespaceError(LANE, `refs/warp/${LANE}/writers/nested/bad`); };
    for (const badRef of [`refs/warp/${LANE}/writers/nested/bad`, `refs/warp/${LANE}/strands/${'b'.repeat(64)}/writers/nested/bad`]) {
      const deniedNsExec = new ConeReadExecutor({
        graph: LANE, access: accessPort(new WarpAccessDenied('no')), cone: nsCone,
        captureTraversal: async () => { throw new InvalidWriterRefNamespaceError(LANE, badRef); },
      });
      expect((await drain(await deniedNsExec.read({
        observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(1)),
      }))).receipt).toMatchObject({ status: 'refused', cause: 'access-denied: no', records: 0, bytes: 0 });
    }
    const nsTravGrant = new WarpTraversalReadGrant({ authority: 'reader', budget: GRANT.budget, aperture });
    const nsTravExec = new ConeReadExecutor({
      graph: LANE, access: accessPort(nsTravGrant),
      cone: nsCone, captureTraversal: nsCapture,
    });
    expect((await drain(await nsTravExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(1)),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_INVALID_WRITER_REF_NAMESPACE, records: 0, bytes: 0 });
    expect(nsCone).not.toHaveBeenCalled();

    // 8. M-A-5b & Probe 2 (M-A-8): Worldline traversal advanceCaptured refuses genuine writer deletion
    // (seedRevision -> tips AND tips -> liveTips), while allowing a concurrent new writer advancing cone/head
    // between captureTraversal and advanceCaptured, and strand advanceCaptured keeps re-seeding.
    const tStore = new InMemoryConeRecordStore();
    const tFeed = new MemoryConeFeed(LANE);
    const ta1 = pushPatch(tFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    const tb1 = pushPatch(tFeed, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));
    const tCone = ConeLaneBasis.ofLane({ lane: LANE, store: tStore, feed: tFeed });
    await tCone.advance();
    const seededHead = await tStore.readBasis(ConeBasisHead.forLane(LANE));
    if (seededHead === null) { throw new Error('expected head'); }
    // (a) seedRevision -> tips deletion (bob present in seedRevision, absent from captured tips).
    const capWithSeed = await CapturedConeBasis.of(nodeCrypto, LANE, { seedRevision: seededHead.revision, tips: new Map([['alice', ta1.sha]]) });
    const capOk = await CapturedConeBasis.of(nodeCrypto, LANE, { seedRevision: seededHead.revision, tips: new Map([['alice', ta1.sha], ['bob', tb1.sha]]) });
    expect(await tCone.advanceCaptured(capWithSeed)).toMatchObject({ code: E_WRITER_REF_DELETED, writerId: 'bob' });
    expect(await tCone.storedCapture(capWithSeed)).toMatchObject({ code: E_WRITER_REF_DELETED, writerId: 'bob' });
    expect(await tCone.advanceCaptured(capOk)).not.toMatchObject({ code: E_WRITER_REF_DELETED });

    // (b) Probe 2 (M-A-8): concurrent new writer bob commits & advances cone/head after capture of {alice} -> MUST SUCCEED!
    const m8Store = new InMemoryConeRecordStore();
    const m8Feed = new MemoryConeFeed(LANE);
    const m8a = pushPatch(m8Feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    const m8Cone = ConeLaneBasis.ofLane({ lane: LANE, store: m8Store, feed: m8Feed });
    const capBeforeBob = await CapturedConeBasis.of(nodeCrypto, LANE, { seedRevision: null, tips: new Map([['alice', m8a.sha]]) });
    pushPatch(m8Feed, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));
    await m8Cone.advance();
    expect(await m8Cone.advanceCaptured(capBeforeBob)).not.toMatchObject({ code: E_WRITER_REF_DELETED });
    const m8Exec = new ConeReadExecutor({
      graph: LANE, access: accessPort(nsTravGrant), cone: async () => m8Cone,
      captureTraversal: async () => capBeforeBob,
    });
    expect((await drain(await m8Exec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(1)),
    }))).receipt).toMatchObject({ status: 'completed' });

    // (c) tips -> liveTips deletion with seedRevision: null (bob in captured tips deleted before advanceCaptured).
    const capDeletedLive = await CapturedConeBasis.of(nodeCrypto, LANE, { seedRevision: null, tips: new Map([['alice', ta1.sha], ['bob', tb1.sha]]) });
    tFeed.chains.delete('bob');
    expect(await tCone.advanceCaptured(capDeletedLive)).toMatchObject({ code: E_WRITER_REF_DELETED, writerId: 'bob' });
    const travExec = new ConeReadExecutor({
      graph: LANE, access: accessPort(nsTravGrant), cone: async () => tCone,
      captureTraversal: async () => capDeletedLive,
    });
    expect((await drain(await travExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new TraversalQuestion(aperture, PageSize.of(1)),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_WRITER_REF_DELETED, records: 0, bytes: 0 });

    // Non-worldline strand advanceCaptured still allows braid drop re-seeding without E_WRITER_REF_DELETED.
    const strandId = 'a'.repeat(64);
    const strandBase = ConeLaneBasis.ofStrandBase({ store: tStore, feed: tFeed, lane: LANE, strandId, baseFrontier: new Map([['alice', ta1.sha]]) });
    const strandCone = ConeLaneBasis.ofStrand({
      store: tStore, feed: tFeed, strandId, base: strandBase,
      tips: new (class extends ConeTipSource { override async tips() { return new Map([['alice', ta1.sha]]); } })(),
    });
    const strandCap = await CapturedConeBasis.of(nodeCrypto, LANE, { seedRevision: null, tips: new Map([['alice', ta1.sha]]) });
    expect(await strandCone.advanceCaptured(strandCap)).not.toMatchObject({ code: E_WRITER_REF_DELETED });
  });
});

describe('HistoricalConeReadExecutor (#1484)', () => {
  it('authorizes before resolution, resolves pinned bases in O(1), enforces ReadBudget, and fails closed when unavailable', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = pushPatch(feed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [
        new NodeAdd('task:1', new Dot('alice', 1)),
        new NodeAdd('task:2', new Dot('alice', 2)),
        new EdgeAdd({ from: 'task:1', to: 'task:2', label: 'blocks', dot: new Dot('alice', 3) }),
        new NodePropSet('task:1', 'status', 'open'),
      ],
    }));
    const derivationService = new FrontierDerivationService({ lane: LANE, store, feed });
    const h1 = await derivationService.verifyWitnessedFrontier({ frontier: new Map([['alice', a1.sha]]) });
    if (!(h1 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }

    // Mutate live feed after H1 — historical read must still see status='open' with 0 writerTips/patchesAfter calls.
    pushPatch(feed, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 3 },
      ops: [new NodePropSet('task:1', 'status', 'closed')],
    }));
    const tipsSpy = vi.spyOn(feed, 'writerTips');
    const patchesSpy = vi.spyOn(feed, 'patchesAfter');
    const visitSpy = vi.spyOn(feed, 'visitPatchesAfter');

    const digest = new ObservationDigest('c'.repeat(64));
    const attempt = new ObservationAttemptId('d'.repeat(32));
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
    const resolveMock = vi.fn(async () => resolved);
    const refs = new Map([[buildConeDerivationRef(LANE, 'h1'), h1.derivation.revision]]);
    store.recordLaneRevision(LANE, h1.derivation.revision);
    const resolver = new HistoricalBasisResolver({
      lane: LANE,
      store,
      custody: { resolve: resolveMock },
      readDerivationRef: async (ref) => refs.get(ref) ?? null,
      verifyLaneRevision: async (lane, rev) => store.hasLaneRevision(lane, rev),
    });

    // Denied request touches neither custody nor store.
    const denied = new HistoricalConeReadExecutor({
      graph: LANE, store, access: accessPort(new WarpAccessDenied('no')), resolver,
    });
    expect((await drain(await denied.read({
      target: { kind: 'coordinate', coordinate: coord },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('task:1', 'status'),
    }))).receipt).toMatchObject({ status: 'refused', records: 0, bytes: 0 });
    expect(resolveMock).not.toHaveBeenCalled();

    // Non-WarpReadGrant decision refuses before storage.
    const wrongGrant = new HistoricalConeReadExecutor({
      graph: LANE,
      store,
      access: accessPort(new WarpTraversalReadGrant({
        authority: 'reader',
        budget: GRANT.budget,
        aperture: TraversalAperture.of({ origin: 'task:1', maxDepth: 1 }),
      })),
      resolver,
    });
    expect((await drain(await wrongGrant.read({
      target: { kind: 'revision', revision: h1.derivation.revision },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    }))).receipt).toMatchObject({ status: 'refused', cause: 'access-denied: the access boundary gave no grant' });

    const executor = new HistoricalConeReadExecutor({
      graph: LANE,
      store,
      access: accessPort(GRANT),
      resolver,
      createId: (namespace, parts) => Promise.resolve([namespace, ...parts].join(':')),
    });

    // Coordinate, revision, derivationId, and verified target reads all succeed in O(1).
    const byCoord = await drain(await executor.read({
      target: { kind: 'coordinate', coordinate: coord },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodePropertyQuestion('task:1', 'status'),
    }));
    expect(byCoord.answers).toMatchObject([{ subject: 'task:1', key: 'status', present: true, value: 'open' }]);
    expect(byCoord.receipt).toMatchObject({ status: 'completed', records: 1 });

    const byRev = await drain(await executor.read({
      target: { kind: 'revision', revision: h1.derivation.revision },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EdgesAroundQuestion('task:1', PageSize.of(5)),
    }));
    expect(byRev.answers).toHaveLength(1);
    expect(byRev.receipt).toMatchObject({ status: 'completed' });

    const byDeriv = await drain(await executor.read({
      target: { kind: 'derivation', derivationId: 'h1' },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EntityInventoryQuestion(PageSize.of(5)),
    }));
    expect(byDeriv.answers).toEqual([]);
    expect(byDeriv.receipt).toMatchObject({ status: 'completed' });

    // Admitted entities in a historical derivation are enumerated by EntityInventoryQuestion.
    const invFeed = new MemoryConeFeed(LANE);
    const admittedPatch = admissionPatch({
      writer: 'alice', lamport: 1, sha: 'e'.repeat(40), firstCounter: 1,
      entities: [{ subject: 'first' }, { subject: 'second' }],
    });
    invFeed.chains.set('alice', [admittedPatch]);
    const invStore = new InMemoryConeRecordStore();
    const invDeriv = await new FrontierDerivationService({ lane: LANE, store: invStore, feed: invFeed })
      .verifyWitnessedFrontier({ frontier: new Map([['alice', admittedPatch.sha]]) });
    if (!(invDeriv instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    const invLogger: LoggerPort = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => invLogger };
    const invExec = new HistoricalConeReadExecutor({
      graph: LANE,
      store: invStore,
      access: accessPort(GRANT),
      resolver: new HistoricalBasisResolver({ lane: LANE, store: invStore }),
      createId: (namespace, parts) => Promise.resolve([namespace, ...parts].join(':')),
      logger: invLogger,
    });
    const invRes = await drain(await invExec.read({
      target: { kind: 'verified', derivation: invDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EntityInventoryQuestion(PageSize.of(1)),
    }));
    expect(invRes.answers).toHaveLength(1);
    expect(invRes.receipt).toBeInstanceOf(CompletedObservationReceipt);
    if (!(invRes.receipt instanceof CompletedObservationReceipt) || !(invRes.receipt.coverage instanceof ContinuedCoverage)) {
      throw new Error('expected continued inventory page');
    }

    // R-5: Resume page 2 using continuation without re-resolving target!
    const invPage2 = await drain(await invExec.read({
      target: { kind: 'verified', derivation: invDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null,
      question: new EntityInventoryQuestion(PageSize.of(1)),
      continuation: invRes.receipt.coverage.continuation,
    }));
    expect(invPage2.answers).toHaveLength(1);
    expect(invPage2.receipt).toMatchObject({ status: 'completed', aggregate: { records: 3 } });

    // R-5: Unknown continuation and binding-mismatch continuation refuse with spent accounting, and denied resume releases pin.
    expect((await drain(await invExec.read({
      target: { kind: 'verified', derivation: invDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null,
      question: new EntityInventoryQuestion(PageSize.of(1)),
      continuation: new PageContinuation(),
    }))).receipt).toMatchObject({ status: 'refused' });

    const pageForMismatch = await drain(await invExec.read({
      target: { kind: 'verified', derivation: invDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EntityInventoryQuestion(PageSize.of(1)),
    }));
    if (!(pageForMismatch.receipt instanceof CompletedObservationReceipt) || !(pageForMismatch.receipt.coverage instanceof ContinuedCoverage)) {
      throw new Error('expected continued page');
    }
    expect((await drain(await invExec.read({
      target: { kind: 'verified', derivation: invDeriv },
      observer: ObserverIdentity.of('person', 'other'), purpose: PURPOSE, budget: null,
      question: new EntityInventoryQuestion(PageSize.of(1)),
      continuation: pageForMismatch.receipt.coverage.continuation,
    }))).receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });

    const denyAccess = accessPort(GRANT);
    const denySpy = vi.spyOn(denyAccess, 'authorizeRead')
      .mockResolvedValueOnce(GRANT)
      .mockResolvedValueOnce(new WarpAccessDenied('revoked'));
    const revokingExec = new HistoricalConeReadExecutor({
      graph: LANE, store: invStore, access: denyAccess,
      resolver: new HistoricalBasisResolver({ lane: LANE, store: invStore }),
      createId: (namespace, parts) => Promise.resolve([namespace, ...parts].join(':')),
    });
    const firstRev = await drain(await revokingExec.read({
      target: { kind: 'verified', derivation: invDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EntityInventoryQuestion(PageSize.of(1)),
    }));
    if (!(firstRev.receipt instanceof CompletedObservationReceipt) || !(firstRev.receipt.coverage instanceof ContinuedCoverage)) {
      throw new Error('expected continued page');
    }
    expect((await drain(await revokingExec.read({
      target: { kind: 'verified', derivation: invDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EntityInventoryQuestion(PageSize.of(1)),
      continuation: firstRev.receipt.coverage.continuation,
    }))).receipt).toMatchObject({ status: 'refused', cause: 'access-denied: revoked' });
    denySpy.mockRestore();

    // Unseen defect on a resumed historical page invokes reportDefect.
    const pageForDefect = await drain(await invExec.read({
      target: { kind: 'verified', derivation: invDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EntityInventoryQuestion(PageSize.of(1)),
    }));
    if (!(pageForDefect.receipt instanceof CompletedObservationReceipt) || !(pageForDefect.receipt.coverage instanceof ContinuedCoverage)) {
      throw new Error('expected continued page');
    }
    vi.spyOn(invStore, 'readRecords').mockRejectedValueOnce(new Error('resumed defect'));
    const defectResumed = await invExec.read({
      target: { kind: 'verified', derivation: invDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EntityInventoryQuestion(PageSize.of(1)),
      continuation: pageForDefect.receipt.coverage.continuation,
    });
    expect(await defectResumed.receipt).toMatchObject({ status: 'failed', cause: 'observation-failed' });
    expect(invLogger.error).toHaveBeenCalledTimes(1);

    const byVerified = await drain(await executor.read({
      target: { kind: 'verified', derivation: h1 },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    }));
    expect(byVerified.answers).toMatchObject([{ subject: 'task:1', present: true }]);
    expect(tipsSpy).not.toHaveBeenCalled();
    expect(patchesSpy).not.toHaveBeenCalled();
    expect(visitSpy).not.toHaveBeenCalled();

    // ReadBudget exhaustion enforced on historical read (edge read needs 3 records, grant allows 1).
    const tightExecutor = new HistoricalConeReadExecutor({
      graph: LANE,
      store,
      access: accessPort(new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 1, bytes: 1024, work: 1 }) })),
      resolver,
    });
    expect((await drain(await tightExecutor.read({
      target: { kind: 'revision', revision: h1.derivation.revision },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EdgeQuestion('task:1', 'task:2', 'blocks'),
    }))).receipt).toMatchObject({ status: 'budget-exhausted', records: 0 });

    // Unmaterialized historical basis settles FailedObservationReceipt with E_HISTORICAL_BASIS_UNAVAILABLE, records: 0, bytes: 0.
    const unavailResolver = new HistoricalBasisResolver({
      lane: LANE,
      store,
      custody: { resolve: async () => new ObservationUnavailable('not-retained') },
      readDerivationRef: async () => null,
    });
    const unavailExec = new HistoricalConeReadExecutor({ graph: LANE, store, access: accessPort(GRANT), resolver: unavailResolver });
    expect((await drain(await unavailExec.read({
      target: { kind: 'coordinate', coordinate: coord },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    }))).receipt).toMatchObject({ status: 'failed', cause: E_HISTORICAL_BASIS_UNAVAILABLE, records: 0, bytes: 0 });

    // Pre-epoch historical basis settles E_DERIVED_BASIS_REBUILD_REQUIRED.
    const preEpochStore = new InMemoryConeRecordStore();
    vi.spyOn(preEpochStore, 'readBasisAt').mockRejectedValueOnce(new DerivedBasisRebuildRequiredError('old'));
    const preEpochExec = new HistoricalConeReadExecutor({
      graph: LANE,
      store: preEpochStore,
      access: accessPort(GRANT),
      resolver: new HistoricalBasisResolver({ lane: LANE, store: preEpochStore, verifyLaneRevision: async () => true }),
    });
    expect((await drain(await preEpochExec.read({
      target: { kind: 'revision', revision: 'f'.repeat(40) },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    }))).receipt).toMatchObject({ status: 'failed', cause: DerivedBasisRebuildRequiredError.CODE, records: 0, bytes: 0 });

    // Unexpected defect during resolution propagates unchanged.
    const defect = new Error('unexpected defect');
    const defectStore = new InMemoryConeRecordStore();
    vi.spyOn(defectStore, 'readBasisAt').mockRejectedValueOnce(defect);
    const defectExec = new HistoricalConeReadExecutor({
      graph: LANE,
      store: defectStore,
      access: accessPort(GRANT),
      resolver: new HistoricalBasisResolver({ lane: LANE, store: defectStore, verifyLaneRevision: async () => true }),
    });
    await expect(defectExec.read({
      target: { kind: 'revision', revision: 'f'.repeat(40) },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    })).rejects.toBe(defect);
    vi.spyOn(defectStore, 'readBasisAt').mockRejectedValueOnce('raw-resolution-fault');
    await expect(defectExec.read({
      target: { kind: 'revision', revision: 'f'.repeat(40) },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    })).rejects.toBe('raw-resolution-fault');

    // Unsupported question (TraversalQuestion), missing openContent, missing createId, and owned-reference admission.
    await expect(executor.read({
      target: { kind: 'revision', revision: h1.derivation.revision },
      observer: OBSERVER, purpose: PURPOSE, budget: null,
      question: new TraversalQuestion(TraversalAperture.of({ origin: 'task:1', maxDepth: 1 }), PageSize.of(1)),
    })).rejects.toThrow(OpticQuestionError);

    const noIdsExec = new HistoricalConeReadExecutor({ graph: LANE, store, access: accessPort(GRANT), resolver });
    await expect(noIdsExec.read({
      target: { kind: 'revision', revision: h1.derivation.revision },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EntityInventoryQuestion(PageSize.of(1)),
    })).rejects.toThrow(OpticQuestionError);

    // Empty basis inventory needs no pin, and pin operational/defect failures are handled.
    const emptyDeriv = await derivationService.verifyWitnessedFrontier({ frontier: new Map() });
    if (!(emptyDeriv instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    expect((await drain(await executor.read({
      target: { kind: 'verified', derivation: emptyDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EntityInventoryQuestion(PageSize.of(1)),
    }))).receipt).toMatchObject({ status: 'completed', records: 0 });

    const pinFail = vi.spyOn(ConeReader.prototype, 'pinReadRoot').mockRejectedValueOnce(new PersistenceError('missing', PersistenceError.E_MISSING_OBJECT));
    expect((await drain(await executor.read({
      target: { kind: 'verified', derivation: h1 },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EntityInventoryQuestion(PageSize.of(1)),
    }))).receipt).toMatchObject({ status: 'failed', cause: PersistenceError.E_MISSING_OBJECT });
    pinFail.mockRejectedValueOnce(new Error('pin defect'));
    await expect(executor.read({
      target: { kind: 'verified', derivation: h1 },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EntityInventoryQuestion(PageSize.of(1)),
    })).rejects.toThrow('pin defect');
    pinFail.mockRejectedValueOnce('raw-pin-fault');
    await expect(executor.read({
      target: { kind: 'verified', derivation: h1 },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EntityInventoryQuestion(PageSize.of(1)),
    })).rejects.toBe('raw-pin-fault');
    pinFail.mockRestore();

    // Content openContent callback + unavailable error + unseen defect reporter.
    const openContent = vi.fn(() => { throw new ConeStoreUnavailableError('open', new Error('offline')); });
    const contentExec = new HistoricalConeReadExecutor({
      graph: LANE, store, access: accessPort(GRANT), resolver, openContent,
    });
    const contentObs = await contentExec.read({
      target: { kind: 'verified', derivation: h1 },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new ContentQuestion(new NodeQuestion('task:1')),
    });
    expect((await drain(contentObs)).receipt).toMatchObject({ status: 'completed' });

    // Trigger openContent missing & provided via ContentAttachment test on a node with content.
    const contentFeed = new MemoryConeFeed(LANE);
    const c1 = pushPatch(contentFeed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('doc', new Dot('alice', 1)), new NodePropSet('doc', '_content', 'blob-handle')],
    }));
    const cStore = new InMemoryConeRecordStore();
    const cDeriv = await new FrontierDerivationService({ lane: LANE, store: cStore, feed: contentFeed })
      .verifyWitnessedFrontier({ frontier: new Map([['alice', c1.sha]]) });
    if (!(cDeriv instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    const cResolver = new HistoricalBasisResolver({ lane: LANE, store: cStore });
    const noContent = new HistoricalConeReadExecutor({ graph: LANE, store: cStore, access: accessPort(GRANT), resolver: cResolver });
    const noContentRes = await drain(await noContent.read({
      target: { kind: 'verified', derivation: cDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new ContentQuestion(new NodeQuestion('doc')),
    }));
    const attachment = noContentRes.answers[0];
    expect(attachment).toBeInstanceOf(OpticContentReading);
    if (!(attachment instanceof OpticContentReading)) { throw new Error('expected content reading'); }
    expect(attachment.attachment).not.toBeNull();
    if (attachment.attachment === null) { throw new Error('expected attachment'); }
    expect(attachment.attachment.id).toBe('blob-handle');
    const att1 = attachment.attachment;
    expect(() => att1.open()).toThrow(OpticQuestionError);
    const withContent = new HistoricalConeReadExecutor({
      graph: LANE, store: cStore, access: accessPort(GRANT), resolver: cResolver, openContent,
    });
    const withContentRes = await drain(await withContent.read({
      target: { kind: 'verified', derivation: cDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new ContentQuestion(new NodeQuestion('doc')),
    }));
    const attachment2 = withContentRes.answers[0];
    expect(attachment2).toBeInstanceOf(OpticContentReading);
    if (!(attachment2 instanceof OpticContentReading) || attachment2.attachment === null) { throw new Error('expected content reading'); }
    expect(attachment2.attachment.id).toBe('blob-handle');
    const att2 = attachment2.attachment;
    expect(() => att2.open()).toThrow(ConeStoreUnavailableError);
    expect(openContent).toHaveBeenCalledOnce();

    // Live ConeReadExecutor also forwards openContent when configured.
    const liveOpenContent = vi.fn(() => { throw new ConeStoreUnavailableError('live-open', new Error('offline')); });
    const liveContentExec = new ConeReadExecutor({
      graph: LANE,
      access: accessPort(GRANT),
      cone: async () => ConeLaneBasis.ofLane({ lane: LANE, store: cStore, feed: contentFeed }),
      openContent: liveOpenContent,
    });
    const liveContentRes = await drain(await liveContentExec.read({
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new ContentQuestion(new NodeQuestion('doc')),
    }));
    const liveAttachment = liveContentRes.answers[0];
    expect(liveAttachment).toBeInstanceOf(OpticContentReading);
    if (!(liveAttachment instanceof OpticContentReading) || liveAttachment.attachment === null) { throw new Error('expected content reading'); }
    expect(liveAttachment.attachment.id).toBe('blob-handle');
    const att3 = liveAttachment.attachment;
    expect(() => att3.open()).toThrow(ConeStoreUnavailableError);
    expect(liveOpenContent).toHaveBeenCalledOnce();

    // Owned-reference admission closed vs open on historical basis.
    const openAdmission = ReferenceAdmissionPolicy.of(OwnedReferenceActivation.forState({ open: true }));
    const ownedStore = new InMemoryConeRecordStore();
    const ownedFeed = new MemoryConeFeed(LANE);
    const o1 = pushPatch(ownedFeed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 2 },
      ops: [
        new NodeAdd('n1', new Dot('alice', 1)),
        new ReferenceAttach({
          graph: new GraphIdentity(LANE),
          owner: NodeRecord.fromLegacyNodeId('n1'),
          slot: new AttachmentKey('child'),
          reference: owned('team/child'),
          observed: ['alice:1'],
          dots: [new Dot('alice', 2)],
        }),
      ],
    }));
    const ownedDeriv = await new FrontierDerivationService({
      lane: LANE, store: ownedStore, feed: ownedFeed, admission: openAdmission,
    }).verifyWitnessedFrontier({ frontier: new Map([['alice', o1.sha]]) });
    if (!(ownedDeriv instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    const ownedResolver = new HistoricalBasisResolver({ lane: LANE, store: ownedStore });
    const closedHist = new HistoricalConeReadExecutor({ graph: LANE, store: ownedStore, access: accessPort(GRANT), resolver: ownedResolver });
    expect((await drain(await closedHist.read({
      target: { kind: 'verified', derivation: ownedDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1'),
    }))).receipt).toMatchObject({ status: 'failed', cause: 'E_GRAPH_REFERENCE_ADMISSION_CLOSED', records: 0, bytes: 0 });
    const openHist = new HistoricalConeReadExecutor({
      graph: LANE, store: ownedStore, access: accessPort(GRANT), resolver: ownedResolver, admission: openAdmission,
    });
    expect((await drain(await openHist.read({
      target: { kind: 'verified', derivation: ownedDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('n1'),
    }))).receipt).toMatchObject({ status: 'completed', records: 1 });

    // Unseen defect callback on receipt-only read + close/releasePins.
    const defectReadStore = new InMemoryConeRecordStore();
    const dReadDeriv = await new FrontierDerivationService({ lane: LANE, store: defectReadStore, feed })
      .verifyWitnessedFrontier({ frontier: new Map([['alice', a1.sha]]) });
    if (!(dReadDeriv instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    vi.spyOn(defectReadStore, 'readRecords').mockRejectedValueOnce(new Error('unseen read defect'));
    const unseenLogger: LoggerPort = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => unseenLogger };
    const unseenExec = new HistoricalConeReadExecutor({
      graph: LANE, store: defectReadStore, access: accessPort(GRANT),
      resolver: new HistoricalBasisResolver({ lane: LANE, store: defectReadStore }),
      logger: unseenLogger,
    });
    const unseenObs = await unseenExec.read({
      target: { kind: 'verified', derivation: dReadDeriv },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: new NodeQuestion('task:1'),
    });
    expect(await unseenObs.receipt).toMatchObject({ status: 'failed', cause: 'observation-failed' });
    expect(unseenLogger.error).toHaveBeenCalledTimes(1);

    executor.close();
    await executor.releasePins();
  });
});
