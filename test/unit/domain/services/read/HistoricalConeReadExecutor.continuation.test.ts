import { describe, expect, it, vi } from 'vitest';
import CompletedObservationReceipt from '../../../../../src/domain/api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../../../../src/domain/api/ContinuedCoverage.ts';
import Coordinate from '../../../../../src/domain/api/Coordinate.ts';
import type { CreateOpaqueId } from '../../../../../src/domain/api/createOpaqueId.ts';
import EdgesAroundQuestion from '../../../../../src/domain/api/EdgesAroundQuestion.ts';
import EntityInventoryQuestion from '../../../../../src/domain/api/EntityInventoryQuestion.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticObservation from '../../../../../src/domain/api/OpticObservation.ts';
import PageContinuation from '../../../../../src/domain/api/PageContinuation.ts';
import PageSize from '../../../../../src/domain/api/PageSize.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import ConeStoreUnavailableError from '../../../../../src/domain/errors/ConeStoreUnavailableError.ts';
import DerivedBasisRebuildRequiredError from '../../../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import OwnedReferenceActivation from '../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import ConeBasis, { type ConeBasisFields } from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeFrontier from '../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeOwnedReferenceMark from '../../../../../src/domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeWriterPosition from '../../../../../src/domain/services/cone/ConeWriterPosition.ts';
import StoredConeBasis from '../../../../../src/domain/services/cone/StoredConeBasis.ts';
import CausalClosureWitness from '../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import ExactDotMembershipWitness from '../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import FrontierDerivationService from '../../../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import HistoricalBasisResolver from '../../../../../src/domain/services/cone/recovery/HistoricalBasisResolver.ts';
import VerifiedDerivationRecord from '../../../../../src/domain/services/cone/recovery/VerifiedDerivationRecord.ts';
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
import ResolvedObservation from '../../../../../src/domain/services/custody/ResolvedObservation.ts';
import HistoricalConeReadExecutor, {
  type HistoricalReadTarget,
} from '../../../../../src/domain/services/read/HistoricalConeReadExecutor.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import { buildConeDerivationRef } from '../../../../../src/domain/utils/ConeRefLayout.ts';
import type WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { admissionPatch } from '../../../../helpers/entityAdmissionPatches.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);
const GRANT = new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 100, bytes: 100_000, work: 100_000 }) });

function pushPatch(feed: MemoryConeFeed, patch: Patch): PatchEntry {
  const chain = feed.chains.get(patch.writer) ?? [];
  const seq = chain.length + 1 + feed.chains.size * 100;
  const sha = `${patch.writer.charCodeAt(0).toString(16)}${seq.toString(16).padStart(38, '0')}`;
  const entry = new PatchEntry({ patch, sha });
  chain.push(entry);
  feed.chains.set(patch.writer, chain);
  return entry;
}

async function drain(obs: OpticObservation) {
  const answers = await Array.fromAsync(obs);
  return { answers, receipt: await obs.receipt };
}

function nextContinuation(receipt: Awaited<OpticObservation['receipt']>): PageContinuation {
  if (!(receipt instanceof CompletedObservationReceipt) || !(receipt.coverage instanceof ContinuedCoverage)) {
    throw new Error('expected continued page');
  }
  return receipt.coverage.continuation;
}

function accessOf(grant: WarpReadGrant): Pick<WarpAccessPort, 'authorizeRead'> {
  return { authorizeRead: async () => grant };
}

function makeResolved(attempt: ObservationAttemptId, digest: ObservationDigest, basisRevision: string): ResolvedObservation {
  return new ResolvedObservation({
    preparation: new ObservationPreparation(attempt, new ObservationBindings({
      basis: basisRevision,
      observer: OBSERVER.toString(),
      question: new ObservationQuestion('edges.around/v1', 1),
      purpose: PURPOSE.toString(),
      budget: new ObservationBudget(GRANT.budget),
      evidence: [],
      dependencies: ObservationDependencyClaim.NONE,
      writePremise: null,
    })),
    record: new ObservationRecord({ preparation: digest, support: digest, core: digest, publication: null }),
    core: new Uint8Array([1]),
  });
}

async function buildTwoBasesFixture() {
  const store = new InMemoryConeRecordStore();
  const feed = new MemoryConeFeed(LANE);
  pushPatch(feed, new Patch({
    writer: 'alice', lamport: 1, context: { alice: 1 },
    ops: [
      new NodeAdd('n1', new Dot('alice', 1)),
      new NodeAdd('n2', new Dot('alice', 2)),
      new NodeAdd('n3', new Dot('alice', 3)),
      new NodeAdd('n4', new Dot('alice', 4)),
      new EdgeAdd({ from: 'n1', to: 'n2', label: 'e1', dot: new Dot('alice', 5) }),
      new EdgeAdd({ from: 'n1', to: 'n3', label: 'e2', dot: new Dot('alice', 6) }),
      new EdgeAdd({ from: 'n1', to: 'n4', label: 'e3', dot: new Dot('alice', 7) }),
    ],
  }));
  const a1 = admissionPatch({
    writer: 'alice', lamport: 2, sha: 'e'.repeat(40), firstCounter: 8,
    entities: [{ subject: 'first' }, { subject: 'second' }],
  });
  feed.chains.get('alice')?.push(a1);
  const service = new FrontierDerivationService({
    lane: LANE, store, feed, anchorDerivation: async (id) => buildConeDerivationRef(LANE, id),
  });
  const h1 = await service.verifyWitnessedFrontier({ frontier: new Map([['alice', a1.sha]]), derivationId: 'drv-1' });
  if (!(h1 instanceof WitnessedFrontierDerivation)) { throw new Error('expected h1'); }
  const b1 = pushPatch(feed, new Patch({
    writer: 'bob', lamport: 3, context: { alice: 7, bob: 1 },
    ops: [new NodeAdd('n5', new Dot('bob', 1)), new EdgeAdd({ from: 'n1', to: 'n5', label: 'e4', dot: new Dot('bob', 2) })],
  }));
  const h2 = await service.verifyWitnessedFrontier({ frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]) });
  if (!(h2 instanceof WitnessedFrontierDerivation)) { throw new Error('expected h2'); }
  return { store, feed, a1, b1, h1, h2 };
}

describe('HistoricalConeReadExecutor continuation target binding (#1484 F-9 / Probe 4)', () => {
  it('binds asked.target across multi-page continuations for revision, coordinate, derivation, and verified targets and releases pins on mismatch', async () => {
    const { store, a1, b1, h1, h2 } = await buildTwoBasesFixture();
    const attemptA = new ObservationAttemptId('a'.repeat(32));
    const attemptB = new ObservationAttemptId('b'.repeat(32));
    const digestA = new ObservationDigest('1'.repeat(64));
    const digestB = new ObservationDigest('2'.repeat(64));
    const obsCoordA = new ObservationCoordinate({ attemptId: attemptA, binding: digestA, record: digestA });
    const obsCoordB = new ObservationCoordinate({ attemptId: attemptB, binding: digestB, record: digestB });
    const coordA = Coordinate.parse(obsCoordA.toString());
    const coordB = Coordinate.parse(obsCoordB.toString());
    const releasePin = vi.fn<() => Promise<void>>(async () => {});
    vi.spyOn(store, 'pinReadRoot').mockImplementation(async () => releasePin);

    store.recordLaneRevision(LANE, h1.derivation.revision);
    store.recordLaneRevision(LANE, h2.derivation.revision);
    const resolver = new HistoricalBasisResolver({
      lane: LANE,
      store,
      custody: {
        resolve: async (parsed) => (
          parsed.toString() === obsCoordA.toString()
            ? makeResolved(attemptA, digestA, h1.derivation.revision)
            : makeResolved(attemptB, digestB, h2.derivation.revision)
        ),
      },
      readDerivationRef: async (ref) => (ref.endsWith('/drv-1') ? h1.derivation.revision : h2.derivation.revision),
      verifyLaneRevision: async (lane, rev) => store.hasLaneRevision(lane, rev),
    });
    let idSeq = 0;
    const executor = new HistoricalConeReadExecutor({
      graph: LANE,
      store,
      access: accessOf(GRANT),
      resolver,
      createId: async (ns, parts) => `${ns}:${parts.join(':')}:${String(++idSeq)}`,
    });

    // 1. Multi-page EdgesAroundQuestion: Page 1 -> Page 2 -> Page 3 pins root and releases on completion!
    const edgesQ = new EdgesAroundQuestion('n1', PageSize.of(1));
    const p1 = await drain(await executor.read({ target: { kind: 'revision', revision: h1.derivation.revision }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ }));
    expect(releasePin).toHaveBeenCalledTimes(0);
    const p2 = await drain(await executor.read({ target: { kind: 'revision', revision: h1.derivation.revision }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ, continuation: nextContinuation(p1.receipt) }));
    expect(releasePin).toHaveBeenCalledTimes(0);
    const p3 = await drain(await executor.read({ target: { kind: 'revision', revision: h1.derivation.revision }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ, continuation: nextContinuation(p2.receipt) }));
    expect(p3.receipt).toMatchObject({ status: 'completed' });
    expect(p3.receipt instanceof CompletedObservationReceipt && p3.receipt.coverage instanceof ContinuedCoverage).toBe(false);
    expect(releasePin).toHaveBeenCalledTimes(1);

    // 2. Revision mismatch refuses with continuation-binding-mismatch and releases inventory pin!
    const invQ = new EntityInventoryQuestion(PageSize.of(1));
    const inv1 = await drain(await executor.read({ target: { kind: 'revision', revision: h1.derivation.revision }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: invQ }));
    const invMismatch = await drain(await executor.read({
      target: { kind: 'revision', revision: h2.derivation.revision },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: invQ, continuation: nextContinuation(inv1.receipt),
    }));
    expect(invMismatch.receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });
    expect(releasePin).toHaveBeenCalledTimes(2);

    // 3. Coordinate target: Coordinate object <-> equivalent string continues cleanly, different coordinate refuses.
    const c1 = await drain(await executor.read({ target: { kind: 'coordinate', coordinate: coordA }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ }));
    const c2 = await drain(await executor.read({ target: { kind: 'coordinate', coordinate: coordA.toString() }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ, continuation: nextContinuation(c1.receipt) }));
    expect(c2.receipt).toMatchObject({ status: 'completed' });
    const cBad = await drain(await executor.read({ target: { kind: 'coordinate', coordinate: coordB }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ, continuation: nextContinuation(c2.receipt) }));
    expect(cBad.receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });

    // 4. Derivation target: different derivationId refuses.
    const d1 = await drain(await executor.read({ target: { kind: 'derivation', derivationId: 'drv-1' }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ }));
    const dBad = await drain(await executor.read({ target: { kind: 'derivation', derivationId: 'drv-2' }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ, continuation: nextContinuation(d1.receipt) }));
    expect(dBad.receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });

    // 5. Verified target: matches WitnessedFrontierDerivation / VerifiedDerivationRecord and ConeFrontier / unsorted Map; rejects mismatched frontier or record.
    const vTargets: readonly [HistoricalReadTarget, HistoricalReadTarget, HistoricalReadTarget] = [
      { kind: 'verified', derivation: h1, expectedFrontier: h1.derivation.frontier },
      { kind: 'verified', derivation: h1.derivation, expectedFrontier: new Map([['alice', a1.sha]]) },
      { kind: 'verified', derivation: h2, expectedFrontier: new Map([['bob', b1.sha], ['alice', a1.sha]]) },
    ];
    const v1 = await drain(await executor.read({ target: vTargets[0], observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ }));
    const v2 = await drain(await executor.read({ target: vTargets[1], observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ, continuation: nextContinuation(v1.receipt) }));
    expect(v2.receipt).toMatchObject({ status: 'completed' });
    const vBad = await drain(await executor.read({ target: vTargets[2], observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ, continuation: nextContinuation(v2.receipt) }));
    expect(vBad.receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });

    // Verified target without expectedFrontier (canonicalFrontierKey -> 'none') & h2 with derivationId === null.
    const vn1 = await drain(await executor.read({ target: { kind: 'verified', derivation: h2 }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ }));
    const vnBad = await drain(await executor.read({ target: vTargets[2], observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ, continuation: nextContinuation(vn1.receipt) }));
    expect(vnBad.receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });

    // M-A-4 (R-21): Verified target with ConeFrontier carrying a mismatched ConeWriterPosition.lamport refuses
    // with continuation-binding-mismatch (both WitnessedFrontierDerivation & VerifiedDerivationRecord) and releases pins,
    // while matching lamport ConeFrontier continues cleanly!
    const badLamportFrontier = new ConeFrontier(new Map([['alice', new ConeWriterPosition(a1.sha, 999)]]));
    const lamInv1 = await drain(await executor.read({
      target: { kind: 'verified', derivation: h1, expectedFrontier: h1.derivation.frontier },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: invQ,
    }));
    const lamBad1 = await drain(await executor.read({
      target: { kind: 'verified', derivation: h1, expectedFrontier: badLamportFrontier },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: invQ, continuation: nextContinuation(lamInv1.receipt),
    }));
    expect(lamBad1.receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });
    expect(releasePin).toHaveBeenCalledTimes(7);

    const lamEdge1 = await drain(await executor.read({
      target: { kind: 'verified', derivation: h1.derivation, expectedFrontier: h1.derivation.frontier },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ,
    }));
    const lamOk = await drain(await executor.read({
      target: { kind: 'verified', derivation: h1.derivation, expectedFrontier: h1.derivation.frontier },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ, continuation: nextContinuation(lamEdge1.receipt),
    }));
    expect(lamOk.receipt).toMatchObject({ status: 'completed' });
    const lamBad2 = await drain(await executor.read({
      target: { kind: 'verified', derivation: h1.derivation, expectedFrontier: badLamportFrontier },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ, continuation: nextContinuation(lamOk.receipt),
    }));
    expect(lamBad2.receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });

    // M-B-4 (R-23): Same revision wrapped with wrong lane, admissionLaw, derivationLaw, or unwitnessed WitnessedFrontierDerivation
    // refuses with continuation-binding-mismatch and releases inventory pins!
    const badLaneRecord = new VerifiedDerivationRecord({
      lane: 'other-lane', derivationId: h1.derivation.derivationId,
      derivationRef: buildConeDerivationRef('other-lane', h1.derivation.derivationId ?? 'drv-1'),
      stored: h1.derivation.stored, admissionLaw: h1.derivation.admissionLaw,
      derivationLaw: h1.derivation.derivationLaw, predecessorRevision: null, patchesValidated: 1,
    });
    const badAdmissionRecord = new VerifiedDerivationRecord({
      lane: LANE, derivationId: h1.derivation.derivationId, derivationRef: h1.derivation.derivationRef,
      stored: h1.derivation.stored, admissionLaw: 'pre-epoch/0',
      derivationLaw: h1.derivation.derivationLaw, predecessorRevision: null, patchesValidated: 1,
    });
    const badLayoutRecord = new VerifiedDerivationRecord({
      lane: LANE, derivationId: h1.derivation.derivationId, derivationRef: h1.derivation.derivationRef,
      stored: h1.derivation.stored, admissionLaw: h1.derivation.admissionLaw,
      derivationLaw: 'other-layout', predecessorRevision: null, patchesValidated: 1,
    });
    const unwitnessedTarget = new WitnessedFrontierDerivation({
      derivation: h1.derivation,
      causalClosure: CausalClosureWitness.unwitnessed(),
      dotMembership: ExactDotMembershipWitness.unwitnessed(),
    });

    for (const forged of [badLaneRecord, badAdmissionRecord, badLayoutRecord, unwitnessedTarget]) {
      const p = await drain(await executor.read({
        target: { kind: 'verified', derivation: h1 },
        observer: OBSERVER, purpose: PURPOSE, budget: null, question: invQ,
      }));
      const refused = await drain(await executor.read({
        target: { kind: 'verified', derivation: forged },
        observer: OBSERVER, purpose: PURPOSE, budget: null, question: invQ, continuation: nextContinuation(p.receipt),
      }));
      expect(refused.receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });
    }
    expect(releasePin).toHaveBeenCalledTimes(12);

    // Direct resolver errors during #validVerifiedTarget: ConeRecordError & DerivedBasisRebuildRequiredError refuse; unexpected error rethrows.
    const resolverSpy = vi.spyOn(HistoricalBasisResolver.prototype, 'fromVerifiedDerivation');
    try {
      const errPage1 = await drain(await executor.read({
        target: { kind: 'verified', derivation: h1 }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ,
      }));
      resolverSpy.mockImplementationOnce(() => {
        throw new Error('unexpected resolver bug');
      });
      await expect(executor.read({
        target: { kind: 'verified', derivation: h1 }, observer: OBSERVER, purpose: PURPOSE, budget: null,
        question: edgesQ, continuation: nextContinuation(errPage1.receipt),
      })).rejects.toThrow('unexpected resolver bug');

      // Also cover ConeRecordError & DerivedBasisRebuildRequiredError branches directly in isVerifiedTargetMismatchError.
      const errPage2 = await drain(await executor.read({
        target: { kind: 'verified', derivation: h1 }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ,
      }));
      resolverSpy.mockImplementationOnce(() => { throw new ConeRecordError('bad'); });
      expect((await drain(await executor.read({
        target: { kind: 'verified', derivation: h1 }, observer: OBSERVER, purpose: PURPOSE, budget: null,
        question: edgesQ, continuation: nextContinuation(errPage2.receipt),
      }))).receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });

      const errPage3 = await drain(await executor.read({
        target: { kind: 'verified', derivation: h1 }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ,
      }));
      resolverSpy.mockImplementationOnce(() => { throw new DerivedBasisRebuildRequiredError('old'); });
      expect((await drain(await executor.read({
        target: { kind: 'verified', derivation: h1 }, observer: OBSERVER, purpose: PURPOSE, budget: null,
        question: edgesQ, continuation: nextContinuation(errPage3.receipt),
      }))).receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });
    } finally {
      resolverSpy.mockRestore();
    }

    // 6. Unknown/expired continuation returns ReadPageRefusal directly from sessions.take.
    const unknownRes = await drain(await executor.read({
      target: { kind: 'revision', revision: h1.derivation.revision },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ, continuation: new PageContinuation(),
    }));
    expect(unknownRes.receipt).toMatchObject({ status: 'refused', cause: 'continuation-unrecognized' });

    await executor.releasePins();
    executor.close();
  });

  it('releases pins on thrown #bindsSession errors (M-A-2) and binds root/frontier/ownedReferences + admission (M-A-3)', async () => {
    const { store, h1 } = await buildTwoBasesFixture();
    const baseRec = h1.derivation;
    const alicePos = baseRec.frontier.position('alice');
    if (alicePos === null) { throw new Error('expected alice position'); }

    const releasePin = vi.fn<() => Promise<void>>(async () => {});
    vi.spyOn(store, 'pinReadRoot').mockImplementation(async () => releasePin);
    const resolver = new HistoricalBasisResolver({ lane: LANE, store });
    const access = accessOf(GRANT);
    let seq = 0;
    const createId: CreateOpaqueId = async (ns, parts) => `${ns}:${parts.join(':')}:${String(++seq)}`;
    const invQ = new EntityInventoryQuestion(PageSize.of(1));
    const executor = new HistoricalConeReadExecutor({ graph: LANE, store, access, resolver, createId });

    // M-A-2 (R-24): Unexpected error thrown from #bindsSession / fromVerifiedDerivation MUST release the held pin before rethrowing.
    const errPage = await drain(await executor.read({
      target: { kind: 'verified', derivation: h1 }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: invQ,
    }));
    expect(releasePin).toHaveBeenCalledTimes(0);
    const throwSpy = vi.spyOn(HistoricalBasisResolver.prototype, 'fromVerifiedDerivation').mockImplementationOnce(() => {
      throw new ConeStoreUnavailableError('read', new Error('disk io'));
    });
    try {
      await expect(executor.read({
        target: { kind: 'verified', derivation: h1 }, observer: OBSERVER, purpose: PURPOSE, budget: null,
        question: invQ, continuation: nextContinuation(errPage.receipt),
      })).rejects.toThrow(ConeStoreUnavailableError);
    } finally {
      throwSpy.mockRestore();
    }
    expect(releasePin).toHaveBeenCalledTimes(1);
    await executor.releasePins();
    expect(releasePin).toHaveBeenCalledTimes(1);

    // M-A-3 (R-25): Forged VerifiedDerivationRecord sharing (lane, revision, derivationId, admissionLaw, derivationLaw)
    // but altering frontier SHA, frontier Lamport, root, or ownedReferences=HELD must refuse and release pins.
    const altSha = '9'.repeat(40);
    // A forged basis differs from the verified basis only in the named fields; it keeps the same witness (#1511).
    const forgedBasis = (changed: Partial<ConeBasisFields>): ConeBasis => new ConeBasis({
      root: baseRec.root, frontier: baseRec.frontier, ownedReferences: baseRec.basis.ownedReferences,
      witness: baseRec.basis.witness, ...changed,
    });
    const makeForged = (basis: ConeBasis): VerifiedDerivationRecord => new VerifiedDerivationRecord({
      lane: baseRec.lane, derivationId: baseRec.derivationId, derivationRef: baseRec.derivationRef,
      stored: new StoredConeBasis(basis, baseRec.revision), admissionLaw: baseRec.admissionLaw,
      derivationLaw: baseRec.derivationLaw, predecessorRevision: null, patchesValidated: 1,
    });
    const forgedRecords: readonly VerifiedDerivationRecord[] = [
      makeForged(forgedBasis({ frontier: new ConeFrontier(new Map([['alice', new ConeWriterPosition(altSha, alicePos.lamport)]])) })),
      makeForged(forgedBasis({ frontier: new ConeFrontier(new Map([['alice', new ConeWriterPosition(alicePos.sha, 999)]])) })),
      makeForged(forgedBasis({ root: ConeRoot.empty() })),
      makeForged(forgedBasis({ ownedReferences: ConeOwnedReferenceMark.HELD })),
    ];
    for (const forged of forgedRecords) {
      const p1 = await drain(await executor.read({
        target: { kind: 'verified', derivation: h1 }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: invQ,
      }));
      const p2 = await drain(await executor.read({
        target: { kind: 'verified', derivation: forged }, observer: OBSERVER, purpose: PURPOSE, budget: null,
        question: invQ, continuation: nextContinuation(p1.receipt),
      }));
      expect(p2.receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });
    }
    expect(releasePin).toHaveBeenCalledTimes(5);

    // Matching WitnessedFrontierDerivation <-> VerifiedDerivationRecord + ConeFrontier <-> ReadonlyMap interop still passes.
    const interop1 = await drain(await executor.read({
      target: { kind: 'verified', derivation: h1, expectedFrontier: baseRec.frontier },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: invQ,
    }));
    const interop2 = await drain(await executor.read({
      target: { kind: 'verified', derivation: baseRec, expectedFrontier: new Map([['alice', alicePos.sha]]) },
      observer: OBSERVER, purpose: PURPOSE, budget: null, question: invQ, continuation: nextContinuation(interop1.receipt),
    }));
    expect(interop2.receipt).toMatchObject({ status: 'completed' });
    await executor.releasePins();
    executor.close();

    // Owned-reference admission enforcement inside #validVerifiedTarget when basis holds owned facts:
    const heldRecord = makeForged(forgedBasis({ ownedReferences: ConeOwnedReferenceMark.HELD }));
    const openExecutor = new HistoricalConeReadExecutor({
      graph: LANE, store, access, resolver, createId,
      admission: ReferenceAdmissionPolicy.of(OwnedReferenceActivation.forState({ open: true })),
    });
    const heldPage1 = await drain(await openExecutor.read({
      target: { kind: 'verified', derivation: heldRecord }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: invQ,
    }));
    const heldPage2 = await drain(await openExecutor.read({
      target: { kind: 'verified', derivation: heldRecord }, observer: OBSERVER, purpose: PURPOSE, budget: null,
      question: invQ, continuation: nextContinuation(heldPage1.receipt),
    }));
    expect(heldPage2.receipt).toMatchObject({ status: 'completed' });

    const refusal = ReferenceAdmissionPolicy.CURRENT.markObstruction('historical cone basis');
    const heldPage3 = await drain(await openExecutor.read({
      target: { kind: 'verified', derivation: heldRecord }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: invQ,
    }));
    const markSpy = vi.spyOn(ReferenceAdmissionPolicy.prototype, 'markObstruction').mockReturnValueOnce(refusal);
    try {
      const refusedHeld = await drain(await openExecutor.read({
        target: { kind: 'verified', derivation: heldRecord }, observer: OBSERVER, purpose: PURPOSE, budget: null,
        question: invQ, continuation: nextContinuation(heldPage3.receipt),
      }));
      expect(refusedHeld.receipt).toMatchObject({ status: 'refused', cause: 'continuation-binding-mismatch' });
    } finally {
      markSpy.mockRestore();
    }
    await openExecutor.releasePins();
    openExecutor.close();
  });

  it('snapshots targets against mid-await mutation, handles EdgesAround pin failure, refuses fresh reads after close(), and drains in-flight pinReadRoot on close/releasePins (#1484 R-32)', async () => {
    const { store, a1, h1, h2 } = await buildTwoBasesFixture();
    store.recordLaneRevision(LANE, h1.derivation.revision);
    store.recordLaneRevision(LANE, h2.derivation.revision);
    const resolver = new HistoricalBasisResolver({
      lane: LANE, store, verifyLaneRevision: async (lane, rev) => store.hasLaneRevision(lane, rev),
    });
    const edgesQ = new EdgesAroundQuestion('n1', PageSize.of(1));

    // 1. Mid-await mutation of both asked.target and expectedFrontier Map during authorizeRead cannot retarget the read!
    const mutableFrontier = new Map([['alice', a1.sha]]);
    const mutableTarget = { kind: 'verified' as const, derivation: h1, expectedFrontier: mutableFrontier };
    const mutatingAccess: Pick<WarpAccessPort, 'authorizeRead'> = {
      authorizeRead: async () => {
        mutableFrontier.set('alice', '0'.repeat(40));
        mutableTarget.derivation = h2;
        return GRANT;
      },
    };
    const mutExec = new HistoricalConeReadExecutor({ graph: LANE, store, access: mutatingAccess, resolver });
    const mutPage1 = await drain(await mutExec.read({
      target: mutableTarget, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ,
    }));
    expect(mutPage1.receipt).toMatchObject({ status: 'completed' });
    expect(mutPage1.answers).toHaveLength(1);
    await mutExec.releasePins();
    mutExec.close();

    // 2. EdgesAroundQuestion fails cleanly when pinReadRoot hits an operational failure.
    const failPinExec = new HistoricalConeReadExecutor({ graph: LANE, store, access: accessOf(GRANT), resolver });
    const pinFailSpy = vi.spyOn(store, 'pinReadRoot').mockRejectedValueOnce(new ConeStoreUnavailableError('pin', new Error('gone')));
    try {
      expect((await drain(await failPinExec.read({
        target: { kind: 'revision', revision: h1.derivation.revision }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ,
      }))).receipt).toMatchObject({ status: 'failed', cause: 'E_CONE_STORE_UNAVAILABLE' });
    } finally {
      pinFailSpy.mockRestore();
    }

    // 3. Fresh read after close() refuses immediately with continuation-session-closed without calling authorizeRead.
    const authSpy = vi.fn(async () => GRANT);
    const closedExec = new HistoricalConeReadExecutor({ graph: LANE, store, access: { authorizeRead: authSpy }, resolver });
    closedExec.close();
    expect((await drain(await closedExec.read({
      target: { kind: 'revision', revision: h1.derivation.revision }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ,
    }))).receipt).toMatchObject({ status: 'refused', cause: 'continuation-session-closed' });
    expect(authSpy).not.toHaveBeenCalled();

    // 4. BP-F-4 (R-33): close() + releasePins() racing an in-flight pinReadRoot() releases the pin AND refuses the read with continuation-session-closed!
    let signalPinEntered!: () => void;
    const pinEntered = new Promise<void>((resolve) => { signalPinEntered = resolve; });
    let resolvePin!: (release: () => Promise<void>) => void;
    const inFlightRelease = vi.fn<() => Promise<void>>(async () => {});
    const raceSpy = vi.spyOn(store, 'pinReadRoot').mockImplementationOnce(async () => {
      signalPinEntered();
      return await new Promise<() => Promise<void>>((resolve) => { resolvePin = resolve; });
    });
    const raceExec = new HistoricalConeReadExecutor({ graph: LANE, store, access: accessOf(GRANT), resolver });
    try {
      const readPromise = raceExec.read({
        target: { kind: 'revision', revision: h1.derivation.revision }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ,
      });
      await pinEntered;
      raceExec.close();
      const releaseAllPromise = raceExec.releasePins();
      resolvePin(inFlightRelease);
      const [obs] = await Promise.all([readPromise, releaseAllPromise]);
      expect((await drain(obs)).receipt).toMatchObject({ status: 'refused', cause: 'continuation-session-closed' });
      expect(inFlightRelease).toHaveBeenCalledTimes(1);
    } finally {
      raceSpy.mockRestore();
    }

    // 5. BP-F-4: close() occurring after read() starts (during authorizeRead) causes acquirePin() to return false WITHOUT calling pinReadRoot().
    const pinSkipSpy = vi.spyOn(store, 'pinReadRoot');
    let execToClose!: HistoricalConeReadExecutor;
    const closingAccess: Pick<WarpAccessPort, 'authorizeRead'> = {
      authorizeRead: async () => {
        execToClose.close();
        return GRANT;
      },
    };
    execToClose = new HistoricalConeReadExecutor({ graph: LANE, store, access: closingAccess, resolver });
    try {
      const midClose = await drain(await execToClose.read({
        target: { kind: 'revision', revision: h1.derivation.revision }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ,
      }));
      expect(midClose.receipt).toMatchObject({ status: 'refused', cause: 'continuation-session-closed' });
      expect(pinSkipSpy).not.toHaveBeenCalled();
    } finally {
      pinSkipSpy.mockRestore();
    }

    // 6. BP-F-2 (R-34): When an in-flight acquirePin's release rejects under concurrent close()+releasePins(),
    // pager stays tracked in #pins so releasePins() retries cleanly on transient failure and throws AggregateError on persistent failure.
    const runRaceWithRelease = async (releaseImpl: () => Promise<void>) => {
      let entered!: () => void;
      const enteredReady = new Promise<void>((resolve) => { entered = resolve; });
      let finishAcquire!: (release: () => Promise<void>) => void;
      const releaseFn = vi.fn<() => Promise<void>>(releaseImpl);
      const spy = vi.spyOn(store, 'pinReadRoot').mockImplementationOnce(async () => {
        entered();
        return await new Promise<() => Promise<void>>((resolve) => { finishAcquire = resolve; });
      });
      const exec = new HistoricalConeReadExecutor({ graph: LANE, store, access: accessOf(GRANT), resolver });
      try {
        const readP = exec.read({
          target: { kind: 'revision', revision: h1.derivation.revision }, observer: OBSERVER, purpose: PURPOSE, budget: null, question: edgesQ,
        });
        await enteredReady;
        exec.close();
        const releaseP = exec.releasePins();
        finishAcquire(releaseFn);
        const [readRes, releaseRes] = await Promise.allSettled([readP, releaseP]);
        return { readRes, releaseRes, releaseFn };
      } finally {
        spy.mockRestore();
      }
    };

    let transientCalls = 0;
    const transient = await runRaceWithRelease(async () => {
      transientCalls += 1;
      if (transientCalls === 1) { throw new Error('transient pin release error'); }
    });
    expect(transient.readRes.status).toBe('rejected');
    expect(transient.releaseRes.status).toBe('fulfilled');
    expect(transient.releaseFn).toHaveBeenCalledTimes(2);

    const persistent = await runRaceWithRelease(async () => { throw new Error('persistent pin release error'); });
    expect(persistent.readRes.status).toBe('rejected');
    expect(persistent.releaseRes.status).toBe('rejected');
    if (persistent.releaseRes.status === 'rejected') {
      expect(persistent.releaseRes.reason).toBeInstanceOf(Error);
      expect(persistent.releaseRes.reason).toMatchObject({ message: 'persistent pin release error' });
    }
    expect(persistent.releaseFn).toHaveBeenCalledTimes(2);
  });
});
