import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../../../../src/domain/errors/RecoveryBudgetError.ts';
import AttachmentKey from '../../../../../../src/domain/graph/AttachmentKey.ts';
import NodeRecord from '../../../../../../src/domain/graph/NodeRecord.ts';
import GraphIdentity from '../../../../../../src/domain/graph/reference/GraphIdentity.ts';
import ConeBasisHead from '../../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeIngest from '../../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeObstruction from '../../../../../../src/domain/services/cone/ConeObstruction.ts';
import ConeWriterDivergedObstruction from '../../../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import LaneConeScope from '../../../../../../src/domain/services/cone/LaneConeScope.ts';
import { DEFAULT_MAX_BASE_HISTORY_WALK_ENTRIES } from '../../../../../../src/domain/services/cone/recovery/AcquisitionAndExtensionGuard.ts';
import { inspectReferencedBaseClocks } from '../../../../../../src/domain/services/cone/recovery/BaseClockInspector.ts';
import { E_DERIVATION_CAUSAL_GAP } from '../../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import CurrentObservationAcquirer from '../../../../../../src/domain/services/cone/recovery/CurrentObservationAcquirer.ts';
import { foldAndWitnessStoredDelta } from '../../../../../../src/domain/services/cone/recovery/CurrentObservationDeltaFold.ts';
import { E_DERIVATION_DOT_REFUTED } from '../../../../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import ExactDotMembershipWitness from '../../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import ReferenceAdmissionPolicy from '../../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import ObservedWriteFrontier from '../../../../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../../../../src/domain/types/ObservedWriterHead.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../../src/domain/types/ops/NodeRemove.ts';
import ReferenceAttach from '../../../../../../src/domain/types/ops/ReferenceAttach.ts';
import { owned } from '../../../../../helpers/graphReferenceFixtures.ts';
import InMemoryConeRecordStore from '../../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';

function pushPatch(feed: MemoryConeFeed, patch: Patch): PatchEntry {
  const chain = feed.chains.get(patch.writer) ?? [];
  const seq = chain.length + 1 + feed.chains.size * 100;
  const sha = `${patch.writer.charCodeAt(0).toString(16)}${seq.toString(16).padStart(38, '0')}`;
  const entry = new PatchEntry({ patch, sha });
  chain.push(entry);
  feed.chains.set(patch.writer, chain);
  return entry;
}

async function seedStoredHead(store: InMemoryConeRecordStore, feed: MemoryConeFeed) {
  await new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) }).advance();
  const stored = await store.readBasis(ConeBasisHead.forLane(LANE));
  if (stored === null) { throw new Error('expected stored head'); }
  return stored;
}

describe('BaseClockInspector Lamport watermark inspection (#1484 R-28)', () => {
  it('witnesses remove-only base tip Lamports in O(1) without patchesAfter on each cold read and covers delta self-Lamports without a base read', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1 }, ops: [new NodeRemove('n1', ['alice:1'])] }));
    const stored = await seedStoredHead(store, feed);

    // Carol in delta references bob's Lamport watermark (bob: 2).
    pushPatch(feed, new Patch({ writer: 'carol', lamport: 3, context: { alice: 1, bob: 2 }, ops: [new NodePropSet('n1', 'k', 'v')] }));
    const patchAtSpy = vi.spyOn(feed, 'patchAt');
    const patchesAfterSpy = vi.spyOn(feed, 'patchesAfter');
    const walkSpy = vi.spyOn(feed, 'visitNewestFirst');

    const ctx = { lane: LANE, store, meteredFeed: feed, admission: ReferenceAdmissionPolicy.CURRENT };
    const r1 = await foldAndWitnessStoredDelta(ctx, stored, await feed.writerTips(LANE));
    expect(r1).not.toBeInstanceOf(ConeObstruction);
    if (r1 instanceof ConeObstruction || r1.seed === null) { throw new Error('expected seed'); }
    expect(r1.seed.witness.causalClosure.isClosed).toBe(true);
    expect(r1.seed.witness.causalClosure.witnessedClockCounters.get('bob')).toBeUndefined();
    expect([...(r1.seed.witness.causalClosure.witnessedLamports.get('bob') ?? [])]).toEqual([2]);
    expect(patchAtSpy.mock.calls.filter(([, evt]) => evt.writerId === 'bob')).toHaveLength(1);
    expect(patchesAfterSpy.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(0);
    expect(walkSpy.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(0);

    // Read 2 (cold read from the stored result of Read 1): Dave also references bob: 2. The persisted witness holds no
    // Lamport set, so the legacy inspection reads bob's base tip once in O(1) (1 patchAt, 0 patchesAfter on bob).
    patchAtSpy.mockClear();
    patchesAfterSpy.mockClear();
    pushPatch(feed, new Patch({ writer: 'dave', lamport: 4, context: { alice: 1, bob: 2 }, ops: [new NodePropSet('n1', 'k2', 'v2')] }));
    const r2 = await foldAndWitnessStoredDelta(ctx, r1.stored, await feed.writerTips(LANE));
    expect(r2).not.toBeInstanceOf(ConeObstruction);
    if (r2 instanceof ConeObstruction || r2.seed === null) { throw new Error('expected seed'); }
    expect(r2.seed.witness.causalClosure.isClosed).toBe(true);
    expect(patchAtSpy.mock.calls.filter(([, evt]) => evt.writerId === 'bob')).toHaveLength(1);
    expect(patchesAfterSpy.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(0);
    expect(walkSpy.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(0);

    // Delta self-Lamports: bob writes L6 in delta and eve references bob: 6 -> 0 patchAt on bob!
    patchAtSpy.mockClear();
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 6, context: { alice: 1 }, ops: [new NodePropSet('n1', 'b', '6')] }));
    pushPatch(feed, new Patch({ writer: 'eve', lamport: 7, context: { alice: 1, bob: 6 }, ops: [new NodePropSet('n1', 'e', '7')] }));
    const r3 = await foldAndWitnessStoredDelta(ctx, r2.stored, await feed.writerTips(LANE));
    expect(r3).not.toBeInstanceOf(ConeObstruction);
    if (r3 instanceof ConeObstruction || r3.seed === null) { throw new Error('expected seed'); }
    expect(r3.seed.witness.causalClosure.isClosed).toBe(true);
    expect(patchAtSpy.mock.calls.filter(([, evt]) => evt.writerId === 'bob')).toHaveLength(0);
  });

  it('reads a base writer with tipLamport > tipClock in O(1) and lazily walks base history on earlier Lamport reference or propagates divergence', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    // Bob writes b1@L2 (remove-only) then b2@L5 (mints bob:1, so tipClock=1 < tipLamport=5).
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1 }, ops: [new NodeRemove('n1', ['alice:1'])] }));
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 5, context: { alice: 1, bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));
    const stored = await seedStoredHead(store, feed);

    // Read 1: carol references bob: 5 -> satisfied in O(1) via tipEntry.lamport.
    pushPatch(feed, new Patch({ writer: 'carol', lamport: 6, context: { alice: 1, bob: 5 }, ops: [new NodePropSet('n2', 'c', '1')] }));
    const ctx = { lane: LANE, store, meteredFeed: feed, admission: ReferenceAdmissionPolicy.CURRENT };
    const patchesAfterSpy = vi.spyOn(feed, 'patchesAfter');
    const walkSpy = vi.spyOn(feed, 'visitNewestFirst');

    const r1 = await foldAndWitnessStoredDelta(ctx, stored, await feed.writerTips(LANE));
    expect(r1).not.toBeInstanceOf(ConeObstruction);
    if (r1 instanceof ConeObstruction || r1.seed === null) { throw new Error('expected seed'); }
    expect(r1.seed.witness.causalClosure.isClosed).toBe(true);
    expect(patchesAfterSpy.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(0);
    expect(walkSpy.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(0);

    // Read 2: dave references bob: 2 (1 < 2 < 5) -> walks newest-first, stops early on L2, closes witness!
    pushPatch(feed, new Patch({ writer: 'dave', lamport: 7, context: { alice: 1, bob: 2 }, ops: [new NodePropSet('n2', 'd', '1')] }));
    const r2 = await foldAndWitnessStoredDelta(ctx, r1.stored, await feed.writerTips(LANE));
    expect(r2).not.toBeInstanceOf(ConeObstruction);
    if (r2 instanceof ConeObstruction || r2.seed === null) { throw new Error('expected seed'); }
    expect(r2.seed.witness.causalClosure.isClosed).toBe(true);
    expect([...(r2.seed.witness.causalClosure.witnessedLamports.get('bob') ?? [])]).toEqual([2, 5]);
    expect(walkSpy.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(1);

    // walkBaseWriterHistory propagates ConeWriterDivergedObstruction if the walk reports divergence.
    const daveOnly = feed.chains.get('dave') ?? [];
    feed.diverged.add('bob');
    const diverged = await inspectReferencedBaseClocks(
      { lane: LANE, store, meteredFeed: feed },
      { baseFrontier: stored.basis.frontier, root: stored.basis.root, entries: daveOnly, dotMembership: ExactDotMembershipWitness.unwitnessed() },
    );
    expect(diverged).toBeInstanceOf(ConeWriterDivergedObstruction);
    feed.diverged.delete('bob');

    // Unresolved claim counter > coveredClock triggers base inspection even when contextCounters are already Lamport-covered.
    const removeBobDot = new PatchEntry({
      sha: '9'.repeat(40),
      patch: new Patch({ writer: 'eve', lamport: 8, context: { bob: 5 }, ops: [new NodeRemove('n2', ['bob:9'])] }),
    });
    const dotWitness = await ExactDotMembershipWitness.fromGenesis([removeBobDot], store, stored.basis.root);
    const inspectedViaClaim = await inspectReferencedBaseClocks(
      { lane: LANE, store, meteredFeed: feed },
      {
        baseFrontier: stored.basis.frontier,
        root: stored.basis.root,
        entries: [removeBobDot],
        dotMembership: dotWitness,
        knownWitnessedLamports: new Map([['bob', new Set([5])]]),
      },
    );
    expect(inspectedViaClaim).not.toBeInstanceOf(ConeObstruction);
    if (inspectedViaClaim instanceof ConeObstruction) { throw new Error('expected result'); }
    expect(inspectedViaClaim.clocks.get('bob')).toBe(1);

    // When knownClockCounters already covers the unresolved claim counter, base inspection is skipped (0 patchAt).
    const claimCovered = await inspectReferencedBaseClocks(
      { lane: LANE, store, meteredFeed: feed },
      {
        baseFrontier: stored.basis.frontier,
        root: stored.basis.root,
        entries: [removeBobDot],
        dotMembership: dotWitness,
        knownClockCounters: new Map([['bob', 9]]),
        knownWitnessedLamports: new Map([['bob', new Set([5])]]),
      },
    );
    expect(claimCovered).not.toBeInstanceOf(ConeObstruction);
    if (claimCovered instanceof ConeObstruction) { throw new Error('expected result'); }
    expect(claimCovered.clocks.size).toBe(0);

    // End-to-end CurrentObservationAcquirer read succeeds cleanly over the base + delta.
    const acquired = await new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) }).acquire();
    expect(acquired).not.toBeInstanceOf(ConeObstruction);
  });

  it('walks base history for non-add gaps and fabricated claims behind empty-context tips (1A/1B), counter-reset tips (1C), and ignores foreign dots (BP-F-2)', async () => {
    // Schedule 1A: non-add self-clock gap (bob:5) hidden behind empty-context property-only tip (lamport: 2, context: {}).
    const storeA = new InMemoryConeRecordStore();
    const feedA = new MemoryConeFeed(LANE);
    pushPatch(feedA, new Patch({ writer: 'bob', lamport: 1, context: { bob: 5 }, ops: [new NodeAdd('n1', new Dot('bob', 1))] }));
    pushPatch(feedA, new Patch({ writer: 'bob', lamport: 2, context: {}, ops: [new NodePropSet('n1', 'p', 'tip')] }));
    const storedA = await seedStoredHead(storeA, feedA);
    pushPatch(feedA, new Patch({ writer: 'carol', lamport: 3, context: { bob: 5 }, ops: [new NodePropSet('n1', 'c', 'ok')] }));
    const acquiredA = await new CurrentObservationAcquirer({ store: storeA, feed: feedA, scope: new LaneConeScope(LANE) }).acquire();
    expect(acquiredA).not.toBeInstanceOf(ConeObstruction);
    if (acquiredA instanceof ConeObstruction) { throw new Error('expected acquiredA'); }
    expect(acquiredA.witness?.causalClosure.isClosed).toBe(true);
    expect(acquiredA.witness?.causalClosure.witnessedClockCounters.get('bob')).toBe(5);

    // Schedule 1B: fabricated dot NodeRemove('n1', ['bob:2']) behind empty-context tip immediately refuses with E_DERIVATION_DOT_REFUTED.
    const storeB = new InMemoryConeRecordStore();
    const feedB = new MemoryConeFeed(LANE);
    pushPatch(feedB, new Patch({ writer: 'bob', lamport: 1, context: { bob: 5 }, ops: [new NodeAdd('n1', new Dot('bob', 1))] }));
    pushPatch(feedB, new Patch({ writer: 'bob', lamport: 2, context: {}, ops: [new NodePropSet('n1', 'p', 'tip')] }));
    const storedB = await seedStoredHead(storeB, feedB);
    pushPatch(feedB, new Patch({ writer: 'carol', lamport: 3, context: { bob: 2 }, ops: [new NodeRemove('n1', ['bob:2'])] }));
    await expect(new CurrentObservationAcquirer({ store: storeB, feed: feedB, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });
    expect((await storeB.readBasis(ConeBasisHead.forLane(LANE)))?.revision).toBe(storedB.revision);

    // Schedule 1C: pre-#1013 counter-reset chain (b1 context bob:10, b2 context bob:2); both reads stay O(1): the persisted witness holds bob's clock 10, so Read 2 closes with no history walk.
    const storeC = new InMemoryConeRecordStore();
    const feedC = new MemoryConeFeed(LANE);
    pushPatch(feedC, new Patch({ writer: 'bob', lamport: 1, context: { bob: 10 }, ops: [new NodeAdd('n1', new Dot('bob', 1))] }));
    pushPatch(feedC, new Patch({ writer: 'bob', lamport: 2, context: { bob: 2 }, ops: [new NodeAdd('n2', new Dot('bob', 2))] }));
    const storedC = await seedStoredHead(storeC, feedC);
    const ctxC = { lane: LANE, store: storeC, meteredFeed: feedC, admission: ReferenceAdmissionPolicy.CURRENT };
    const rangeSpyC = vi.spyOn(feedC, 'patchesAfter');
    const walkSpyC = vi.spyOn(feedC, 'visitNewestFirst');

    pushPatch(feedC, new Patch({ writer: 'carol', lamport: 3, context: { bob: 2 }, ops: [new NodePropSet('n2', 'c', '1')] }));
    const r1 = await foldAndWitnessStoredDelta(ctxC, storedC, await feedC.writerTips(LANE));
    expect(r1).not.toBeInstanceOf(ConeObstruction);
    if (r1 instanceof ConeObstruction || r1.seed === null) { throw new Error('expected seed r1'); }
    expect(r1.seed.witness.causalClosure.isClosed).toBe(true);
    expect(rangeSpyC.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(0);
    expect(walkSpyC.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(0);

    pushPatch(feedC, new Patch({ writer: 'dave', lamport: 4, context: { bob: 10 }, ops: [new NodePropSet('n2', 'd', '1')] }));
    const r2 = await foldAndWitnessStoredDelta(ctxC, r1.stored, await feedC.writerTips(LANE));
    expect(r2).not.toBeInstanceOf(ConeObstruction);
    if (r2 instanceof ConeObstruction || r2.seed === null) { throw new Error('expected seed r2'); }
    expect(r2.seed.witness.causalClosure.isClosed).toBe(true);
    expect(r2.seed.witness.causalClosure.witnessedClockCounters.get('bob')).toBe(10);
    expect(rangeSpyC.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(0);
    expect(walkSpyC.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(0);

    // BP-F-2: foreign dots in NodeAdd, EdgeAdd, and ReferenceAttach MUST NOT inflate writer's self-clock in BaseClockInspector.
    const foreignFeed = new MemoryConeFeed(LANE);
    const foreignTip = pushPatch(foreignFeed, new Patch({
      writer: 'bob',
      lamport: 1,
      context: {},
      ops: [
        new NodeAdd('x1', new Dot('alice', 99)),
        new EdgeAdd({ from: 'x1', to: 'x2', label: 'rel', dot: new Dot('alice', 100) }),
        new ReferenceAttach({
          graph: new GraphIdentity(LANE),
          owner: NodeRecord.fromLegacyNodeId('x1'),
          slot: new AttachmentKey('foreign-slot'),
          reference: owned('team/foreign'),
          observed: ['alice:99'],
          dots: [new Dot('alice', 101)],
        }),
        new ReferenceAttach({
          graph: new GraphIdentity(LANE),
          owner: NodeRecord.fromLegacyNodeId('x1'),
          slot: new AttachmentKey('own-slot'),
          reference: owned('team/own'),
          observed: ['bob:1'],
          dots: [new Dot('bob', 3)],
        }),
      ],
    }));
    const refEntry = new PatchEntry({
      sha: '8'.repeat(40),
      patch: new Patch({ writer: 'carol', lamport: 2, context: { bob: 50 }, ops: [] }),
    });
    const bobPos = storedA.basis.frontier.position('bob');
    if (bobPos === null) { throw new Error('expected bobPos'); }
    const foreignFrontier = storedA.basis.frontier.advanced('bob', bobPos);
    const patchedFeed = new MemoryConeFeed(LANE);
    patchedFeed.chains.set('bob', [new PatchEntry({ patch: foreignTip.patch, sha: bobPos.sha })]);
    const foreignInspected = await inspectReferencedBaseClocks(
      { lane: LANE, store: storeA, meteredFeed: patchedFeed },
      {
        baseFrontier: foreignFrontier,
        root: storedA.basis.root,
        entries: [refEntry],
        dotMembership: ExactDotMembershipWitness.unwitnessed(),
      },
    );
    expect(foreignInspected).not.toBeInstanceOf(ConeObstruction);
    if (foreignInspected instanceof ConeObstruction) { throw new Error('expected result'); }
    expect(foreignInspected.clocks.get('bob')).toBe(3);
    // Unsatisfied walk to genesis sets exactUpperBound: true (inspectedWriters includes 'bob').
    expect(foreignInspected.inspectedWriters.has('bob')).toBe(true);
  });

  it('keeps known counter clock in replay decision (#3), bounds newest-first walk (#4), and enforces modern dot requirements (#5)', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 1, context: { bob: 9 }, ops: [new NodeAdd('n1', new Dot('bob', 1))] }));
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 4, context: {}, ops: [new NodePropSet('n1', 'k', '4')] }));
    const bTip = pushPatch(feed, new Patch({ writer: 'bob', lamport: 20, context: { bob: 1 }, ops: [new NodePropSet('n1', 'k', '20')] }));
    const stored = await seedStoredHead(store, feed);
    const patchesAfterSpy = vi.spyOn(feed, 'patchesAfter');
    const walkSpy = vi.spyOn(feed, 'visitNewestFirst');

    // Thread #3: knownClockCounters covers bob:9 while tipLamport covers bob:20 -> 0 patchesAfter calls!
    const delta3 = [
      new PatchEntry({ sha: 'a'.repeat(40), patch: new Patch({ writer: 'c1', lamport: 21, context: { bob: 9 }, ops: [] }) }),
      new PatchEntry({ sha: 'b'.repeat(40), patch: new Patch({ writer: 'c2', lamport: 22, context: { bob: 20 }, ops: [] }) }),
    ];
    const res3 = await inspectReferencedBaseClocks(
      { lane: LANE, store, meteredFeed: feed },
      {
        baseFrontier: stored.basis.frontier, root: stored.basis.root, entries: delta3,
        dotMembership: ExactDotMembershipWitness.unwitnessed(),
        knownClockCounters: new Map([['bob', 9]]),
      },
    );
    expect(res3).not.toBeInstanceOf(ConeObstruction);
    expect(patchesAfterSpy).not.toHaveBeenCalled();
    expect(walkSpy).not.toHaveBeenCalled();

    // Thread #4a: newest-first walk stops early after 2 entries on a 3-entry chain (does not read genesis).
    const needL4 = new PatchEntry({ sha: 'c'.repeat(40), patch: new Patch({ writer: 'c3', lamport: 23, context: { bob: 4 }, ops: [] }) });
    let walked = 0;
    const res4 = await inspectReferencedBaseClocks(
      { lane: LANE, store, meteredFeed: feed, chargeBaseHistoryWalk: (n) => { walked += n; } },
      { baseFrontier: stored.basis.frontier, root: stored.basis.root, entries: [needL4], dotMembership: ExactDotMembershipWitness.unwitnessed() },
    );
    expect(res4).not.toBeInstanceOf(ConeObstruction);
    expect(walked).toBe(2);
    if (!(res4 instanceof ConeObstruction)) {
      expect(res4.inspectedWriters.has('bob')).toBe(false);
    }

    // Thread #4b: guard maxBaseHistoryWalkEntries ceiling fails closed with E_RECOVERY_BUDGET_EXHAUSTED.
    pushPatch(feed, new Patch({ writer: 'c3', lamport: 23, context: { bob: 15 }, ops: [new NodePropSet('n1', 'v', '15')] }));
    await expect(new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) })
      .acquire({ maxBaseHistoryWalkEntries: 1 }))
      .rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });

    // Thread #4c: local default walk ceiling (256) enforced when inspectReferencedBaseClocks is called without a guard.
    const bigStore = new InMemoryConeRecordStore();
    const bigFeed = new MemoryConeFeed(LANE);
    for (let i = 1; i <= DEFAULT_MAX_BASE_HISTORY_WALK_ENTRIES + 1; i += 1) {
      pushPatch(bigFeed, new Patch({ writer: 'bob', lamport: i, context: {}, ops: [new NodePropSet('n1', 'i', i)] }));
    }
    const bigHead = await seedStoredHead(bigStore, bigFeed);
    const needMissing = new PatchEntry({ sha: 'd'.repeat(40), patch: new Patch({ writer: 'c4', lamport: 999, context: { bob: 999 }, ops: [] }) });
    await expect(inspectReferencedBaseClocks(
      { lane: LANE, store: bigStore, meteredFeed: bigFeed },
      { baseFrontier: bigHead.basis.frontier, root: bigHead.basis.root, entries: [needMissing], dotMembership: ExactDotMembershipWitness.unwitnessed() },
    )).rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });

    // Thread #5: modern observedFrontier patch referencing bob:20 (when bob only has dot 9, L20) fails closed with E_DERIVATION_CAUSAL_GAP!
    const modStore = new InMemoryConeRecordStore();
    const modFeed = new MemoryConeFeed(LANE);
    pushPatch(modFeed, new Patch({ writer: 'bob', lamport: 20, context: { bob: 1 }, ops: [new NodeAdd('n1', new Dot('bob', 1))] }));
    await seedStoredHead(modStore, modFeed);
    const bobHead = modFeed.chains.get('bob')?.[0] ?? bTip;
    pushPatch(modFeed, new Patch({
      writer: 'carol', lamport: 21, context: { bob: 20 }, ops: [new NodePropSet('n1', 'm', 'bad')],
      observedFrontier: new ObservedWriteFrontier(LANE, [ObservedWriterHead.fromEntry('bob', bobHead.sha, bobHead)]),
    }));
    await expect(new CurrentObservationAcquirer({ store: modStore, feed: modFeed, scope: new LaneConeScope(LANE) })
      .acquire({ maxAttempts: 1 }))
      .rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });
  });

  it('counts the Lamport of every delta patch of one writer, so none of them needs a base read (#1512)', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('n1', new Dot('bob', 1))] }));
    const stored = await seedStoredHead(store, feed);
    const patchAtSpy = vi.spyOn(feed, 'patchAt');
    const delta = [['bob', 21, {}], ['bob', 22, {}], ['carol', 23, { bob: 21 }], ['dave', 24, { bob: 22 }]] as const;

    const inspected = await inspectReferencedBaseClocks({ lane: LANE, store, meteredFeed: feed }, {
      baseFrontier: stored.basis.frontier, root: stored.basis.root, dotMembership: ExactDotMembershipWitness.unwitnessed(),
      entries: delta.map(([writer, lamport, context]) => new PatchEntry({
        sha: String(lamport).repeat(20), patch: new Patch({ writer, lamport, context, ops: [] }),
      })),
    });

    expect(inspected).not.toBeInstanceOf(ConeObstruction);
    expect(patchAtSpy).not.toHaveBeenCalled();
  });

  // Oracle: bob's base tip has Lamport 5 but clock 1. A legacy context may name that Lamport, so the
  // tip answers it. A patch with an observed frontier names a clock, so only the full chain can answer.
  it.each([
    { form: 'a legacy context counter by the tip Lamport', observed: false, walks: 0, exact: false },
    { form: 'an observed-frontier counter by the clock alone', observed: true, walks: 1, exact: true },
  ])('answers $form (#1512)', async ({ observed, walks, exact }) => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('n1', new Dot('bob', 1))] }));
    const tip = pushPatch(feed, new Patch({ writer: 'bob', lamport: 5, context: { bob: 1 }, ops: [new NodePropSet('n1', 'k', 'v')] }));
    const stored = await seedStoredHead(store, feed);
    const walkSpy = vi.spyOn(feed, 'visitNewestFirst');
    const frontier = new ObservedWriteFrontier(LANE, [ObservedWriterHead.fromEntry('bob', tip.sha, tip)]);

    const inspected = await inspectReferencedBaseClocks({ lane: LANE, store, meteredFeed: feed }, {
      baseFrontier: stored.basis.frontier, root: stored.basis.root, dotMembership: ExactDotMembershipWitness.unwitnessed(),
      entries: [new PatchEntry({ sha: 'c'.repeat(40), patch: new Patch({
        writer: 'carol', lamport: 6, context: { bob: 5 }, ops: [], ...(observed ? { observedFrontier: frontier } : {}),
      }) })],
    });

    if (inspected instanceof ConeObstruction) { throw new Error('expected an inspection'); }
    expect(walkSpy).toHaveBeenCalledTimes(walks);
    expect(inspected.clocks.get('bob')).toBe(1);
    expect(inspected.inspectedWriters.has('bob')).toBe(exact);
  });
});
