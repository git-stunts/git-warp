import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeBasisHead from '../../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeIngest from '../../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeObstruction from '../../../../../../src/domain/services/cone/ConeObstruction.ts';
import ConeWriterDivergedObstruction from '../../../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import LaneConeScope from '../../../../../../src/domain/services/cone/LaneConeScope.ts';
import { inspectReferencedBaseClocks } from '../../../../../../src/domain/services/cone/recovery/BaseClockInspector.ts';
import CurrentObservationAcquirer from '../../../../../../src/domain/services/cone/recovery/CurrentObservationAcquirer.ts';
import { foldAndWitnessStoredDelta } from '../../../../../../src/domain/services/cone/recovery/CurrentObservationDeltaFold.ts';
import ExactDotMembershipWitness from '../../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import { extendSeededStoredDelta } from '../../../../../../src/domain/services/cone/recovery/SeededStoredDeltaWitness.ts';
import ReferenceAdmissionPolicy from '../../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../../src/domain/types/ops/NodeRemove.ts';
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
  it('witnesses remove-only base tip Lamports in O(1) without patchesAfter and reuses knownWitnessedLamports across extensions', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1 }, ops: [new NodeRemove('n1', ['alice:1'])] }));
    const stored = await seedStoredHead(store, feed);

    // Carol in delta references bob's Lamport watermark (bob: 2).
    pushPatch(feed, new Patch({ writer: 'carol', lamport: 3, context: { alice: 1, bob: 2 }, ops: [new NodePropSet('n1', 'k', 'v')] }));
    const patchAtSpy = vi.spyOn(feed, 'patchAt');
    const patchesAfterSpy = vi.spyOn(feed, 'patchesAfter');

    const ctx = { lane: LANE, store, meteredFeed: feed, admission: ReferenceAdmissionPolicy.CURRENT };
    const r1 = await foldAndWitnessStoredDelta(ctx, stored, await feed.writerTips(LANE));
    expect(r1).not.toBeInstanceOf(ConeObstruction);
    if (r1 instanceof ConeObstruction || r1.seed === null) { throw new Error('expected seed'); }
    expect(r1.seed.witness.causalClosure.isClosed).toBe(true);
    expect(r1.seed.witness.causalClosure.witnessedClockCounters.get('bob')).toBeUndefined();
    expect([...(r1.seed.witness.causalClosure.witnessedLamports.get('bob') ?? [])]).toEqual([2]);
    expect(patchAtSpy.mock.calls.filter(([, evt]) => evt.writerId === 'bob')).toHaveLength(1);
    expect(patchesAfterSpy.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(0);

    // Read 2: Dave also references bob: 2 -> already covered by knownWitnessedLamports (0 patchAt, 0 patchesAfter on bob!).
    patchAtSpy.mockClear();
    patchesAfterSpy.mockClear();
    pushPatch(feed, new Patch({ writer: 'dave', lamport: 4, context: { alice: 1, bob: 2 }, ops: [new NodePropSet('n1', 'k2', 'v2')] }));
    const r2 = await extendSeededStoredDelta(ctx, r1.seed, await feed.writerTips(LANE));
    expect(r2).not.toBeInstanceOf(ConeObstruction);
    if (r2 instanceof ConeObstruction || r2.seed === null) { throw new Error('expected seed'); }
    expect(r2.seed.witness.causalClosure.isClosed).toBe(true);
    expect(patchAtSpy.mock.calls.filter(([, evt]) => evt.writerId === 'bob')).toHaveLength(0);
    expect(patchesAfterSpy.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(0);

    // Delta self-Lamports: bob writes L6 in delta and eve references bob: 6 -> 0 patchAt on bob!
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 6, context: { alice: 1 }, ops: [new NodePropSet('n1', 'b', '6')] }));
    pushPatch(feed, new Patch({ writer: 'eve', lamport: 7, context: { alice: 1, bob: 6 }, ops: [new NodePropSet('n1', 'e', '7')] }));
    const r3 = await extendSeededStoredDelta(ctx, r2.seed, await feed.writerTips(LANE));
    expect(r3).not.toBeInstanceOf(ConeObstruction);
    if (r3 instanceof ConeObstruction || r3.seed === null) { throw new Error('expected seed'); }
    expect(r3.seed.witness.causalClosure.isClosed).toBe(true);
    expect(patchAtSpy.mock.calls.filter(([, evt]) => evt.writerId === 'bob')).toHaveLength(0);
  });

  it('retains base writer with tipLamport > tipClock and lazily walks base history on earlier Lamport reference or propagates divergence', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    // Bob writes b1@L2 (remove-only) then b2@L5 (mints bob:1, so tipClock=1 < tipLamport=5).
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1 }, ops: [new NodeRemove('n1', ['alice:1'])] }));
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 5, context: { alice: 1, bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));
    const stored = await seedStoredHead(store, feed);

    // Read 1: carol references bob: 5 -> satisfied in O(1) via tipEntry.lamport, leaving bob in uninspectedBaseFrontier.
    pushPatch(feed, new Patch({ writer: 'carol', lamport: 6, context: { alice: 1, bob: 5 }, ops: [new NodePropSet('n2', 'c', '1')] }));
    const ctx = { lane: LANE, store, meteredFeed: feed, admission: ReferenceAdmissionPolicy.CURRENT };
    const patchesAfterSpy = vi.spyOn(feed, 'patchesAfter');

    const r1 = await foldAndWitnessStoredDelta(ctx, stored, await feed.writerTips(LANE));
    expect(r1).not.toBeInstanceOf(ConeObstruction);
    if (r1 instanceof ConeObstruction || r1.seed === null) { throw new Error('expected seed'); }
    expect(r1.seed.witness.causalClosure.isClosed).toBe(true);
    expect(r1.seed.uninspectedBaseFrontier.position('bob')).not.toBeNull();
    expect(patchesAfterSpy.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(0);

    // Read 2: dave references bob: 2 (1 < 2 < 5) -> walks patchesAfter(null..b2), discovers L2, marks bob inspected!
    pushPatch(feed, new Patch({ writer: 'dave', lamport: 7, context: { alice: 1, bob: 2 }, ops: [new NodePropSet('n2', 'd', '1')] }));
    const r2 = await extendSeededStoredDelta(ctx, r1.seed, await feed.writerTips(LANE));
    expect(r2).not.toBeInstanceOf(ConeObstruction);
    if (r2 instanceof ConeObstruction || r2.seed === null) { throw new Error('expected seed'); }
    expect(r2.seed.witness.causalClosure.isClosed).toBe(true);
    expect(r2.seed.uninspectedBaseFrontier.position('bob')).toBeNull();
    expect([...(r2.seed.witness.causalClosure.witnessedLamports.get('bob') ?? [])]).toEqual([2, 5]);
    expect(patchesAfterSpy.mock.calls.filter(([, w]) => w === 'bob')).toHaveLength(1);

    // walkBaseWriterHistory propagates ConeWriterDivergedObstruction if patchesAfter reports divergence.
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
});
