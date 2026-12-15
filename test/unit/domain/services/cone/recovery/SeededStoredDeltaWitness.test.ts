import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import PersistenceError from '../../../../../../src/domain/errors/PersistenceError.ts';
import ConeBasis from '../../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeFrontier from '../../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeFold from '../../../../../../src/domain/services/cone/ConeFold.ts';
import ConeIngest from '../../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeLaneBasis from '../../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeObstruction from '../../../../../../src/domain/services/cone/ConeObstruction.ts';
import ConeRecordKey from '../../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRecoveryObstruction from '../../../../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import ConeWriterDivergedObstruction from '../../../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeWriterPosition from '../../../../../../src/domain/services/cone/ConeWriterPosition.ts';
import LaneConeScope from '../../../../../../src/domain/services/cone/LaneConeScope.ts';
import CausalClosureWitness, {
  E_DERIVATION_CAUSAL_GAP,
  E_DERIVATION_CAUSAL_UNWITNESSED,
} from '../../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from '../../../../../../src/domain/services/cone/recovery/ConeDotPageUnavailableObstruction.ts';
import CurrentObservationAcquirer from '../../../../../../src/domain/services/cone/recovery/CurrentObservationAcquirer.ts';
import { foldAndWitnessStoredDelta } from '../../../../../../src/domain/services/cone/recovery/CurrentObservationDeltaFold.ts';
import {
  E_DERIVATION_DOT_MISSING_EVIDENCE,
  E_DERIVATION_DOT_REFUTED,
} from '../../../../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import ExactDotMembershipWitness from '../../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import HistoricalPatchUnavailableObstruction from '../../../../../../src/domain/services/cone/recovery/HistoricalPatchUnavailableObstruction.ts';
import MeteredConePatchFeed from '../../../../../../src/domain/services/cone/recovery/MeteredConePatchFeed.ts';
import {
  extendSeededStoredDelta,
  frontierDominatesAndAdvances,
  frontierDominatesOrEquals,
  recordObservedTips,
  verifyKnownFrontierAncestry,
  verifyTipAdvanceAncestry,
} from '../../../../../../src/domain/services/cone/recovery/SeededStoredDeltaWitness.ts';
import ReferenceAdmissionPolicy from '../../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../../src/domain/types/ops/NodeRemove.ts';
import { EventId } from '../../../../../../src/domain/utils/EventId.ts';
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

async function seedUnwitnessedHead(store: InMemoryConeRecordStore, feed: MemoryConeFeed) {
  const stored = await seedStoredHead(store, feed);
  const unwitnessed = new ConeBasis(stored.basis.root, stored.basis.frontier, stored.basis.ownedReferences, null);
  return store.forceHead(ConeBasisHead.forLane(LANE), unwitnessed);
}

describe('SeededStoredDeltaWitness & Round 3 probes (1A, 1B, 1C, 3/F-8, 5/F-10)', () => {
  it('Probe 1A: single-read sample-stale retry inspecting previously unreferenced base writer succeeds', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    pushPatch(feed, new Patch({ writer: 'dave', lamport: 1, context: { dave: 1 }, ops: [new NodeAdd('d1', new Dot('dave', 1))] }));
    await seedStoredHead(store, feed);
    // Warm cone/head holds {alice, dave}. Bob writes observing alice:1 (leaving dave uninspected).
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));

    let scans = 0;
    const origTips = feed.writerTips.bind(feed);
    vi.spyOn(feed, 'writerTips').mockImplementation(async (lane) => {
      scans += 1;
      if (scans === 2) {
        // Between T_1 and T_2 of Attempt 1, carol registers observing previously unreferenced base writer dave:1.
        pushPatch(feed, new Patch({ writer: 'carol', lamport: 3, context: { dave: 1, carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))] }));
      }
      return await origTips(lane);
    });

    const acquirer = new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) });
    const acquired = await acquirer.acquire();
    expect(acquired).not.toBeInstanceOf(ConeObstruction);
    if (acquired instanceof ConeObstruction) { throw new Error('expected observation'); }
    expect(acquired.basis.frontier.writerCount).toBe(4);
    expect(acquired.witness?.causalClosure.isClosed).toBe(true);
  });

  it('Probe 1B: sequential reads on same ConeLaneBasis extend delta-seeded witness across previously unreferenced base writer', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    pushPatch(feed, new Patch({ writer: 'dave', lamport: 1, context: { dave: 1 }, ops: [new NodeAdd('d1', new Dot('dave', 1))] }));
    await seedStoredHead(store, feed);
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));

    const cone = ConeLaneBasis.ofLane({ lane: LANE, store, feed });
    const read1 = await cone.acquireCurrentObservation();
    expect(read1).not.toBeInstanceOf(ConeObstruction);

    // Second sequential read: carol arrives observing dave:1 (uninspected during read1).
    pushPatch(feed, new Patch({ writer: 'carol', lamport: 3, context: { dave: 1, carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))] }));
    const read2 = await cone.acquireRetainedCurrentObservation();
    expect(read2).not.toBeInstanceOf(ConeObstruction);
    if (read2 instanceof ConeObstruction) { throw new Error('expected stored basis'); }
    expect(read2.basis.frontier.writerCount).toBe(4);
  });

  it('Probe 1C: sequential read after delta-seeded witness rejects fabricated dot with E_DERIVATION_DOT_REFUTED', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    // Dave is at clock 2 (skipping dave:1).
    pushPatch(feed, new Patch({ writer: 'dave', lamport: 1, context: { dave: 2 }, ops: [new NodeAdd('d2', new Dot('dave', 2))] }));
    await seedStoredHead(store, feed);
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));

    const acquirer = new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) });
    const read1 = await acquirer.acquire();
    expect(read1).not.toBeInstanceOf(ConeObstruction);

    // Carol fabricates a NodeRemove targeting unminted dave:1 -> must throw E_DERIVATION_DOT_REFUTED immediately!
    pushPatch(feed, new Patch({ writer: 'carol', lamport: 3, context: { dave: 2, carol: 1 }, ops: [new NodeRemove('d2', ['dave:1'])] }));
    await expect(acquirer.acquire({ maxAttempts: 3 })).rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });
  });

  it('Probe 3 (F-8): adopts fresher cone/head updated by foldCommitted with zero patch decodes instead of re-decoding from stale cached seed', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    const cone = ConeLaneBasis.ofLane({ lane: LANE, store, feed });

    // Read 1 caches #cachedSeed at a1.
    const r1 = await cone.acquireCurrentObservation();
    expect(r1).not.toBeInstanceOf(ConeObstruction);

    // 5 committed writes advance cone/head to a6 without going through acquirer.
    let parentSha = a1.sha;
    for (let i = 2; i <= 6; i += 1) {
      const entry = pushPatch(feed, new Patch({
        writer: 'alice', lamport: i, context: { alice: i }, ops: [new NodeAdd(`n${String(i)}`, new Dot('alice', i))],
      }));
      await cone.foldCommitted(entry, parentSha);
      parentSha = entry.sha;
    }

    feed.ranges.length = 0;
    const r2 = await cone.acquireCurrentObservation({ maxPatchDecodes: 2 });
    expect(r2).not.toBeInstanceOf(ConeObstruction);
    if (r2 instanceof ConeObstruction) { throw new Error('expected basis'); }
    expect(r2.frontier.position('alice')?.lamport).toBe(6);
    expect(feed.ranges).toEqual([]);
  });

  it('Probe 5 (F-10): bounded dot-page lookahead witnesses empty-context property-only tip across higher dot page and surfaces lookahead errors', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    // Alice mints dot alice:300 (page 1, since CONE_DOT_PAGE_SPAN = 256), then commits empty-context property-only tip.
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: {}, ops: [new NodeAdd('n1', new Dot('alice', 300))] }));
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 2, context: {}, ops: [new NodePropSet('n1', 'k', 'prop-tip')] }));
    const stored = await seedUnwitnessedHead(store, feed);

    // Bob references alice:200 (page 0, where alice has no dots; alice:300 lives on lookahead page 1).
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 3, context: { alice: 200, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const acquirer = new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) });
    const acquired = await acquirer.acquire();
    expect(acquired).not.toBeInstanceOf(ConeObstruction);
    if (acquired instanceof ConeObstruction) { throw new Error('expected observation'); }
    expect(acquired.witness?.causalClosure.isClosed).toBe(true);

    // Lookahead read (pages 1..4) hitting E_MISSING_OBJECT returns ConeDotPageUnavailableObstruction; non-missing error rethrows.
    const ctx = { lane: LANE, store, meteredFeed: feed, admission: ReferenceAdmissionPolicy.CURRENT };
    const tips = await feed.writerTips(LANE);
    const lookaheadRoute = ConeRecordKey.forDotPage('node', 'alice', 1).route;
    const origRead = store.readRecords.bind(store);
    vi.spyOn(store, 'readRecords').mockImplementation(async (root, keys) => {
      if (keys.some((key) => key.route === lookaheadRoute)) {
        throw new PersistenceError('missing lookahead page', PersistenceError.E_MISSING_OBJECT);
      }
      return await origRead(root, keys);
    });
    expect(await foldAndWitnessStoredDelta(ctx, stored, tips)).toBeInstanceOf(ConeDotPageUnavailableObstruction);
    vi.restoreAllMocks();

    vi.spyOn(store, 'readRecords').mockImplementation(async (root, keys) => {
      if (keys.some((key) => key.route === lookaheadRoute)) {
        throw new PersistenceError('lookahead io failure', PersistenceError.E_REF_IO);
      }
      return await origRead(root, keys);
    });
    await expect(foldAndWitnessStoredDelta(ctx, stored, tips)).rejects.toMatchObject({ code: PersistenceError.E_REF_IO });
    vi.restoreAllMocks();
  });

  it('covers frontierDominatesAndAdvances, CausalClosureWitness.extendedWithBaseClocks, and extendSeededStoredDelta obstruction branches', async () => {
    const p1 = new ConeWriterPosition('a'.repeat(40), 1);
    const p1b = new ConeWriterPosition('b'.repeat(40), 1);
    const p2 = new ConeWriterPosition('c'.repeat(40), 2);
    const base = new ConeFrontier(new Map([['alice', p1]]));
    expect(frontierDominatesAndAdvances(base, base)).toBe(false); // identical
    expect(frontierDominatesAndAdvances(ConeFrontier.empty(), base)).toBe(false); // missing writer
    expect(frontierDominatesAndAdvances(new ConeFrontier(new Map([['alice', p1b]])), base)).toBe(false); // same lamport diff sha
    expect(frontierDominatesAndAdvances(base, new ConeFrontier(new Map([['alice', p2]])))).toBe(false); // lower lamport
    expect(frontierDominatesAndAdvances(new ConeFrontier(new Map([['alice', p2]])), base)).toBe(true); // higher lamport
    expect(frontierDominatesAndAdvances(new ConeFrontier(new Map([['alice', p1], ['bob', p1]])), base)).toBe(true); // added writer

    // CausalClosureWitness.extendedWithBaseClocks rejects unwitnessed predecessor.
    const unwitnessed = CausalClosureWitness.unwitnessed();
    expect(() => unwitnessed.extendedWithBaseClocks({
      baseClockCounters: new Map([['alice', 1]]), entries: [], frontier: ConeFrontier.empty(),
    })).toThrowError(expect.objectContaining({ code: E_DERIVATION_CAUSAL_UNWITNESSED }));
    expect(() => unwitnessed.extendedWithBaseClocks({
      baseClockCounters: new Map(), entries: [], frontier: ConeFrontier.empty(),
    })).toThrowError(expect.objectContaining({ code: E_DERIVATION_CAUSAL_UNWITNESSED }));

    // extendSeededStoredDelta obstruction branches (unwitnessed fallback seed with uninspectedBaseFrontier): fold obstruction, dot-page unavailable, other ConeRecordError, base clock obstruction.
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    pushPatch(feed, new Patch({ writer: 'dave', lamport: 1, context: { dave: 1 }, ops: [new NodeAdd('d1', new Dot('dave', 1))] }));
    const stored = await seedUnwitnessedHead(store, feed);
    pushPatch(feed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const ctx = { lane: LANE, store, meteredFeed: feed, admission: ReferenceAdmissionPolicy.CURRENT };
    const first = await foldAndWitnessStoredDelta(ctx, stored, await feed.writerTips(LANE));
    if (first instanceof ConeObstruction || first.seed === null) { throw new Error('expected seed'); }

    pushPatch(feed, new Patch({ writer: 'carol', lamport: 3, context: { dave: 1, carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))] }));
    const tips2 = await feed.writerTips(LANE);
    const unavailableEvt = new EventId(1, 'carol', 'e'.repeat(40), 0);

    // 1. Fold obstruction from ConeFold.fold returning ConeRecoveryObstruction('unavailable').
    vi.spyOn(ConeFold, 'fold').mockResolvedValueOnce(new ConeRecoveryObstruction(unavailableEvt, 'unavailable'));
    expect(await extendSeededStoredDelta(ctx, first.seed, tips2)).toBeInstanceOf(HistoricalPatchUnavailableObstruction);

    // 2. Dot-page unavailable during ExactDotMembershipWitness.extended -> ConeDotPageUnavailableObstruction.
    vi.spyOn(ExactDotMembershipWitness.prototype, 'extended').mockRejectedValueOnce(
      new ConeRecordError('missing dot page', { code: E_CONE_DOT_PAGE_UNAVAILABLE }),
    );
    expect(await extendSeededStoredDelta(ctx, first.seed, tips2)).toBeInstanceOf(ConeDotPageUnavailableObstruction);

    // 3. Non-dot ConeRecordError during ExactDotMembershipWitness.extended -> rethrows.
    vi.spyOn(ExactDotMembershipWitness.prototype, 'extended').mockRejectedValueOnce(
      new ConeRecordError('corrupt dot page', { code: 'E_CONE_RECORD_CORRUPT' }),
    );
    await expect(extendSeededStoredDelta(ctx, first.seed, tips2)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });

    // 4. Base clock inspection obstruction during extendSeededStoredDelta -> propagates obstruction.
    vi.spyOn(feed, 'patchAt').mockResolvedValueOnce(new ConeRecoveryObstruction(unavailableEvt, 'unavailable'));
    expect(await extendSeededStoredDelta(ctx, first.seed, tips2)).toBeInstanceOf(HistoricalPatchUnavailableObstruction);

    // 5. Same-frontier cached seed fast path (Acquirer second read with no changes -> 0 patch reads).
    const acquirer = new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) });
    const a1 = await acquirer.acquire();
    expect(a1).not.toBeInstanceOf(ConeObstruction);
    feed.ranges.length = 0;
    const a2 = await acquirer.acquire();
    expect(a2).not.toBeInstanceOf(ConeObstruction);
    expect(feed.ranges).toEqual([]);
  });
});

describe('Round 4 Baker Street probes (M-A-9, A, B, C, D, E)', () => {
  it('M-A-9 (R-11): preserves obstructed in-flight retry seed (torn-causal-gap AND missing-evidence) when ConeIngest advances cone/head between attempts', async () => {
    // 1. torn-causal-gap retry seed must NOT be replaced by unverified cone/head published before Attempt 2.
    const gapStore = new InMemoryConeRecordStore();
    const gapFeed = new MemoryConeFeed(LANE);
    pushPatch(gapFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    pushPatch(gapFeed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 2, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    let gapScans = 0;
    const origGapTips = gapFeed.writerTips.bind(gapFeed);
    vi.spyOn(gapFeed, 'writerTips').mockImplementation(async (lane) => {
      gapScans += 1;
      const tips = await origGapTips(lane);
      if (gapScans === 2) {
        // After Attempt 1's T_2 (before Attempt 2), carol commits and ConeIngest publishes {alice, bob, carol} to cone/head.
        const c1 = pushPatch(gapFeed, new Patch({ writer: 'carol', lamport: 3, context: { carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))] }));
        const adv = await new ConeIngest({ store: gapStore, feed: gapFeed, scope: new LaneConeScope(LANE) }).advance();
        expect(adv.settled()).not.toBeInstanceOf(ConeObstruction);
        expect((await gapStore.readBasis(ConeBasisHead.forLane(LANE)))?.basis.frontier.position('carol')?.sha).toBe(c1.sha);
      }
      return tips;
    });
    const gapAcquirer = new CurrentObservationAcquirer({ store: gapStore, feed: gapFeed, scope: new LaneConeScope(LANE) });
    await expect(gapAcquirer.acquire({ maxAttempts: 2 })).rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });

    // 2. missing-evidence retry seed (causalClosure.isClosed === true, dotMembership.status === 'unresolved')
    // must ALSO NOT be replaced by unverified cone/head published before Attempt 2.
    const missStore = new InMemoryConeRecordStore();
    const missFeed = new MemoryConeFeed(LANE);
    pushPatch(missFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    pushPatch(missFeed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 }, ops: [new NodeRemove('n1', ['alice:2'])] }));
    let missScans = 0;
    const origMissTips = missFeed.writerTips.bind(missFeed);
    vi.spyOn(missFeed, 'writerTips').mockImplementation(async (lane) => {
      missScans += 1;
      const tips = await origMissTips(lane);
      if (missScans === 2) {
        const c1 = pushPatch(missFeed, new Patch({ writer: 'carol', lamport: 3, context: { carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))] }));
        const adv = await new ConeIngest({ store: missStore, feed: missFeed, scope: new LaneConeScope(LANE) }).advance();
        expect(adv.settled()).not.toBeInstanceOf(ConeObstruction);
        expect((await missStore.readBasis(ConeBasisHead.forLane(LANE)))?.basis.frontier.position('carol')?.sha).toBe(c1.sha);
      }
      return tips;
    });
    const missAcquirer = new CurrentObservationAcquirer({ store: missStore, feed: missFeed, scope: new LaneConeScope(LANE) });
    await expect(missAcquirer.acquire({ maxAttempts: 2 })).rejects.toMatchObject({ code: E_DERIVATION_DOT_MISSING_EVIDENCE });
  });

  it('Probes A, B, C (R-12): reads stored and cachedSeed before T_1 so concurrent writes and concurrent acquire() retry sample-stale cleanly', async () => {
    // Probe A: Concurrent new writer bob commits & advances cone/head during T_1 -> retries sample-stale instead of E_WRITER_REF_DELETED.
    const storeA = new InMemoryConeRecordStore();
    const feedA = new MemoryConeFeed(LANE);
    pushPatch(feedA, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    await seedStoredHead(storeA, feedA);
    let scansA = 0;
    const origTipsA = feedA.writerTips.bind(feedA);
    vi.spyOn(feedA, 'writerTips').mockImplementation(async (lane) => {
      scansA += 1;
      const snapshot = await origTipsA(lane);
      if (scansA === 1) {
        const b1 = pushPatch(feedA, new Patch({ writer: 'bob', lamport: 2, context: { bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
        const adv = await new ConeIngest({ store: storeA, feed: feedA, scope: new LaneConeScope(LANE) }).advance();
        expect(adv.settled()).not.toBeInstanceOf(ConeObstruction);
        expect((await storeA.readBasis(ConeBasisHead.forLane(LANE)))?.basis.frontier.position('bob')?.sha).toBe(b1.sha);
      }
      return snapshot;
    });
    const resA = await new CurrentObservationAcquirer({ store: storeA, feed: feedA, scope: new LaneConeScope(LANE) }).acquire();
    expect(resA).not.toBeInstanceOf(ConeObstruction);
    if (resA instanceof ConeObstruction) { throw new Error('expected resA'); }
    expect(resA.basis.frontier.writerCount).toBe(2);

    // Probe B: Concurrent existing writer alice advances a1 -> a2 & folds into cone/head during T_1 -> retries sample-stale instead of cone_writer_diverged.
    const storeB = new InMemoryConeRecordStore();
    const feedB = new MemoryConeFeed(LANE);
    pushPatch(feedB, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    await seedStoredHead(storeB, feedB);
    let scansB = 0;
    const origTipsB = feedB.writerTips.bind(feedB);
    vi.spyOn(feedB, 'writerTips').mockImplementation(async (lane) => {
      scansB += 1;
      const snapshot = await origTipsB(lane);
      if (scansB === 1) {
        const a2 = pushPatch(feedB, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
        const adv = await new ConeIngest({ store: storeB, feed: feedB, scope: new LaneConeScope(LANE) }).advance();
        expect(adv.settled()).not.toBeInstanceOf(ConeObstruction);
        expect((await storeB.readBasis(ConeBasisHead.forLane(LANE)))?.basis.frontier.position('alice')?.sha).toBe(a2.sha);
      }
      return snapshot;
    });
    const resB = await new CurrentObservationAcquirer({ store: storeB, feed: feedB, scope: new LaneConeScope(LANE) }).acquire();
    expect(resB).not.toBeInstanceOf(ConeObstruction);
    if (resB instanceof ConeObstruction) { throw new Error('expected resB'); }
    expect(resB.basis.frontier.position('alice')?.lamport).toBe(2);

    // Probe C: Concurrent acquire() Call 2 updates #cachedSeed with new writer bob while Call 1 awaits T_1 (stored === null) -> both succeed!
    const storeC = new InMemoryConeRecordStore();
    const feedC = new MemoryConeFeed(LANE);
    pushPatch(feedC, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const acquirerC = new CurrentObservationAcquirer({ store: storeC, feed: feedC, scope: new LaneConeScope(LANE) });
    let releaseCall1!: () => void;
    const call1Gate = new Promise<void>((resolve) => { releaseCall1 = resolve; });
    let markCall1Parked!: () => void;
    const call1Parked = new Promise<void>((resolve) => { markCall1Parked = resolve; });
    let scansC = 0;
    const origTipsC = feedC.writerTips.bind(feedC);
    vi.spyOn(feedC, 'writerTips').mockImplementation(async (lane) => {
      scansC += 1;
      const snapshot = await origTipsC(lane);
      if (scansC === 1) {
        markCall1Parked();
        await call1Gate;
      }
      return snapshot;
    });
    const call1Promise = acquirerC.acquire();
    await call1Parked;
    pushPatch(feedC, new Patch({ writer: 'bob', lamport: 2, context: { bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const resC2 = await acquirerC.acquire();
    releaseCall1();
    const resC1 = await call1Promise;
    expect(resC2).not.toBeInstanceOf(ConeObstruction);
    expect(resC1).not.toBeInstanceOf(ConeObstruction);
    if (resC1 instanceof ConeObstruction) { throw new Error('expected resC1'); }
    expect(resC1.basis.frontier.writerCount).toBe(2);
  });

  it('Probes D & E (R-13): retains empty-context base writer for higher-page checks, skips redundant patchAt on covered clocks, and refutes fabricated dots', async () => {
    // Probe D: alice mints dots across page 0 (1, 100) and page 1 (300) then commits empty-context property-only tip.
    const storeD = new InMemoryConeRecordStore();
    const feedD = new MemoryConeFeed(LANE);
    pushPatch(feedD, new Patch({
      writer: 'alice', lamport: 1, context: {},
      ops: [
        new NodeAdd('n1', new Dot('alice', 1)),
        new NodeAdd('n100', new Dot('alice', 100)),
        new NodeAdd('n300', new Dot('alice', 300)),
      ],
    }));
    pushPatch(feedD, new Patch({ writer: 'alice', lamport: 2, context: {}, ops: [new NodePropSet('n1', 'k', 'prop')] }));
    await seedUnwitnessedHead(storeD, feedD);

    const acquirerD = new CurrentObservationAcquirer({ store: storeD, feed: feedD, scope: new LaneConeScope(LANE) });
    // Read 1: bob references alice:100 (page 0) -> succeeds; alice retained in uninspectedBaseFrontier (tipClock === 0).
    pushPatch(feedD, new Patch({ writer: 'bob', lamport: 3, context: { alice: 100, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const readD1 = await acquirerD.acquire();
    expect(readD1).not.toBeInstanceOf(ConeObstruction);

    // Read 2: carol references alice:50 (already covered <= 100) -> ZERO patchAt calls for alice!
    const patchAtSpy = vi.spyOn(feedD, 'patchAt');
    pushPatch(feedD, new Patch({ writer: 'carol', lamport: 4, context: { alice: 50, carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))] }));
    const readD2 = await acquirerD.acquire();
    expect(readD2).not.toBeInstanceOf(ConeObstruction);
    expect(patchAtSpy).not.toHaveBeenCalled();

    // Read 3: dave references alice:300 (page 1 > 100) -> inspects alice on page 1 and succeeds!
    pushPatch(feedD, new Patch({ writer: 'dave', lamport: 5, context: { alice: 300, dave: 1 }, ops: [new NodeAdd('d1', new Dot('dave', 1))] }));
    const readD3 = await acquirerD.acquire();
    expect(readD3).not.toBeInstanceOf(ConeObstruction);
    if (readD3 instanceof ConeObstruction) { throw new Error('expected readD3'); }
    expect(readD3.witness?.causalClosure.isClosed).toBe(true);
    expect(patchAtSpy).toHaveBeenCalledTimes(1);

    // Probe E: alice mints 1 and 300 (skipping 280), empty-context property-only tip;
    // Read 1 checks alice:1; Read 2 has fabricated NodeRemove for alice:280 -> E_DERIVATION_DOT_REFUTED!
    const storeE = new InMemoryConeRecordStore();
    const feedE = new MemoryConeFeed(LANE);
    pushPatch(feedE, new Patch({
      writer: 'alice', lamport: 1, context: {},
      ops: [new NodeAdd('n1', new Dot('alice', 1)), new NodeAdd('n300', new Dot('alice', 300))],
    }));
    pushPatch(feedE, new Patch({ writer: 'alice', lamport: 2, context: {}, ops: [new NodePropSet('n1', 'k', 'prop')] }));
    await seedStoredHead(storeE, feedE);

    const acquirerE = new CurrentObservationAcquirer({ store: storeE, feed: feedE, scope: new LaneConeScope(LANE) });
    pushPatch(feedE, new Patch({ writer: 'bob', lamport: 3, context: { alice: 1, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    expect(await acquirerE.acquire()).not.toBeInstanceOf(ConeObstruction);

    pushPatch(feedE, new Patch({
      writer: 'carol', lamport: 4, context: { alice: 300, carol: 1 },
      ops: [new NodeRemove('n1', ['alice:280'])],
    }));
    await expect(acquirerE.acquire({ maxAttempts: 3 })).rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });
  });
});

describe('Round 5 Baker Street probes (R-14: M-A-1a, M-A-1b, force-fork, incomparable merge, dominance guards)', () => {
  it('M-A-1a & M-A-1b: detects writer rollback on non-adopted cone/head and leaves cone/head unchanged', async () => {
    // M-A-1a: #cachedSeed = {alice: a2}, cone/head = {alice: a1, bob: b2}, bob rolls back b2 -> b1.
    const storeA = new InMemoryConeRecordStore();
    const feedA = new MemoryConeFeed(LANE);
    pushPatch(feedA, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const a2 = pushPatch(feedA, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
    const acqA = new CurrentObservationAcquirer({ store: storeA, feed: feedA, scope: new LaneConeScope(LANE) });
    expect(await acqA.acquire()).not.toBeInstanceOf(ConeObstruction);

    // Seed an incomparable cone/head = {alice: a1, bob: b2} (alice behind a2, bob at b2).
    const peerFeedA = new MemoryConeFeed(LANE);
    peerFeedA.chains.set('alice', [feedA.chains.get('alice')![0]!]);
    const b1 = pushPatch(peerFeedA, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const b2 = pushPatch(peerFeedA, new Patch({ writer: 'bob', lamport: 2, context: { bob: 2 }, ops: [new NodeAdd('b2', new Dot('bob', 2))] }));
    await new ConeIngest({ store: storeA, feed: peerFeedA, scope: new LaneConeScope(LANE) }).advance();
    const headBeforeA = await storeA.readBasis(ConeBasisHead.forLane(LANE));
    // Live feed rolls bob back to b1 while alice stays at a2.
    feedA.chains.set('bob', [b1]);
    const resA = await acqA.acquire();
    expect(resA).toBeInstanceOf(ConeWriterDivergedObstruction);
    if (!(resA instanceof ConeWriterDivergedObstruction)) { throw new Error('expected diverged'); }
    expect(resA).toMatchObject({ writerId: 'bob', foldedSha: b2.sha, tipSha: b1.sha });
    expect((await storeA.readBasis(ConeBasisHead.forLane(LANE)))?.revision).toBe(headBeforeA?.revision);
    expect(a2.sha).toBeDefined();

    // M-A-1b: #cachedSeed = {alice: a1, bob: b2}, cone/head = {alice: a2, bob: b1}, alice rolls back a2 -> a1.
    const storeB = new InMemoryConeRecordStore();
    const feedB = new MemoryConeFeed(LANE);
    const ba1 = pushPatch(feedB, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const bb1 = pushPatch(feedB, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const bb2 = pushPatch(feedB, new Patch({ writer: 'bob', lamport: 2, context: { bob: 2 }, ops: [new NodeAdd('b2', new Dot('bob', 2))] }));
    const acqB = new CurrentObservationAcquirer({ store: storeB, feed: feedB, scope: new LaneConeScope(LANE) });
    expect(await acqB.acquire()).not.toBeInstanceOf(ConeObstruction);

    // Seed incomparable cone/head = {alice: a2, bob: b1}.
    const peerFeedB = new MemoryConeFeed(LANE);
    peerFeedB.chains.set('alice', [ba1]);
    const ba2 = pushPatch(peerFeedB, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
    peerFeedB.chains.set('bob', [bb1]);
    await new ConeIngest({ store: storeB, feed: peerFeedB, scope: new LaneConeScope(LANE) }).advance();
    const headBeforeB = await storeB.readBasis(ConeBasisHead.forLane(LANE));
    // Live feed has alice rolled back to a1 and bob at b2 (matching #cachedSeed!).
    feedB.chains.set('alice', [ba1]);
    feedB.chains.set('bob', [bb1, bb2]);
    const resB = await acqB.acquire();
    expect(resB).toBeInstanceOf(ConeWriterDivergedObstruction);
    if (!(resB instanceof ConeWriterDivergedObstruction)) { throw new Error('expected diverged'); }
    expect(resB).toMatchObject({ writerId: 'alice', foldedSha: ba2.sha, tipSha: ba1.sha });
    expect((await storeB.readBasis(ConeBasisHead.forLane(LANE)))?.revision).toBe(headBeforeB?.revision);
  });

  it('detects higher-Lamport force-fork when adopting fresher cone/head and allows legitimate incomparable merge without rollback', async () => {
    // 1. Higher-Lamport force-fork: #cachedSeed = {alice: a2 (lamport 2)}, cone/head = {alice: a2_fork (lamport 3)} not descending from a2.
    const forkStore = new InMemoryConeRecordStore();
    const forkFeed = new MemoryConeFeed(LANE);
    const fa1 = pushPatch(forkFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const fa2 = pushPatch(forkFeed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
    const forkAcq = new CurrentObservationAcquirer({ store: forkStore, feed: forkFeed, scope: new LaneConeScope(LANE) });
    expect(await forkAcq.acquire()).not.toBeInstanceOf(ConeObstruction);

    // Replace alice chain with forked commit at higher lamport 3 (not containing fa2) and advance cone/head to it.
    const forkAltFeed = new MemoryConeFeed(LANE);
    forkAltFeed.chains.set('alice', [fa1]);
    const fa2Fork = new PatchEntry({
      patch: new Patch({ writer: 'alice', lamport: 3, context: { alice: 1 }, ops: [new NodeAdd('afork', new Dot('alice', 3))] }),
      sha: 'f'.repeat(40),
    });
    forkAltFeed.chains.get('alice')!.push(fa2Fork);
    const forkAltStore = new InMemoryConeRecordStore();
    await new ConeIngest({ store: forkAltStore, feed: forkAltFeed, scope: new LaneConeScope(LANE) }).advance();
    const forkHead = await forkAltStore.readBasis(ConeBasisHead.forLane(LANE));
    if (forkHead === null) { throw new Error('expected forkHead'); }
    const currentHead = await forkStore.readBasis(ConeBasisHead.forLane(LANE));
    await forkStore.publishBasis(ConeBasisHead.forLane(LANE), forkHead.basis, currentHead);
    forkFeed.chains.set('alice', [fa1, fa2Fork]);

    const forkRes = await forkAcq.acquire();
    expect(forkRes).toBeInstanceOf(ConeWriterDivergedObstruction);
    if (!(forkRes instanceof ConeWriterDivergedObstruction)) { throw new Error('expected diverged'); }
    expect(forkRes).toMatchObject({ writerId: 'alice', foldedSha: fa2.sha, tipSha: fa2Fork.sha });

    // 2. Legitimate incomparable merge without rollback: #cachedSeed = {alice: a2}, cone/head = {alice: a1, bob: b2}, tips = {alice: a2, bob: b2}.
    const mergeStore = new InMemoryConeRecordStore();
    const mergeFeed = new MemoryConeFeed(LANE);
    const ma1 = pushPatch(mergeFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const ma2 = pushPatch(mergeFeed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
    const mergeAcq = new CurrentObservationAcquirer({ store: mergeStore, feed: mergeFeed, scope: new LaneConeScope(LANE) });
    expect(await mergeAcq.acquire()).not.toBeInstanceOf(ConeObstruction);

    const peerMergeFeed = new MemoryConeFeed(LANE);
    peerMergeFeed.chains.set('alice', [ma1]);
    const mb1 = pushPatch(peerMergeFeed, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const mb2 = pushPatch(peerMergeFeed, new Patch({ writer: 'bob', lamport: 2, context: { bob: 2 }, ops: [new NodeAdd('b2', new Dot('bob', 2))] }));
    await new ConeIngest({ store: mergeStore, feed: peerMergeFeed, scope: new LaneConeScope(LANE) }).advance();
    mergeFeed.chains.set('bob', [mb1, mb2]);

    const merged = await mergeAcq.acquire();
    expect(merged).not.toBeInstanceOf(ConeObstruction);
    if (merged instanceof ConeObstruction) { throw new Error('expected merged'); }
    expect(merged.basis.frontier.position('alice')?.sha).toBe(ma2.sha);
    expect(merged.basis.frontier.position('bob')?.sha).toBe(mb2.sha);
    const promoted = await mergeStore.readBasis(ConeBasisHead.forLane(LANE));
    expect(promoted?.basis.frontier.position('alice')?.sha).toBe(ma2.sha);
    expect(promoted?.basis.frontier.position('bob')?.sha).toBe(mb2.sha);
  });

  it('covers frontierDominatesOrEquals, MeteredConePatchFeed.verifyAncestry, and verifyKnownFrontierAncestry helper branches', async () => {
    const p1 = new ConeWriterPosition('a'.repeat(40), 1);
    const p1b = new ConeWriterPosition('b'.repeat(40), 1);
    const p2 = new ConeWriterPosition('c'.repeat(40), 2);
    const f1 = new ConeFrontier(new Map([['alice', p1]]));
    const f1b = new ConeFrontier(new Map([['alice', p1b]]));
    const f2 = new ConeFrontier(new Map([['alice', p2]]));
    expect(frontierDominatesOrEquals(f1, f1)).toBe(true);
    expect(frontierDominatesOrEquals(f2, f1)).toBe(true);
    expect(frontierDominatesOrEquals(ConeFrontier.empty(), f1)).toBe(false);
    expect(frontierDominatesOrEquals(f1b, f1)).toBe(false);
    expect(frontierDominatesOrEquals(f1, f2)).toBe(false);

    // Direct verifyKnownFrontierAncestry via MeteredConePatchFeed: 0 patch decodes, deterministic sorting & deduplication.
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const a2 = pushPatch(feed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
    const a3 = pushPatch(feed, new Patch({ writer: 'alice', lamport: 3, context: { alice: 3 }, ops: [new NodeAdd('a3', new Dot('alice', 3))] }));
    const b1 = pushPatch(feed, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const b2 = pushPatch(feed, new Patch({ writer: 'bob', lamport: 2, context: { bob: 2 }, ops: [new NodeAdd('b2', new Dot('bob', 2))] }));
    const meteredFeed = new MeteredConePatchFeed(feed, { maxPatchDecodes: 0 });
    const verifySpy = vi.spyOn(feed, 'verifyAncestry');
    const known1 = new ConeFrontier(new Map([
      ['bob', new ConeWriterPosition(b1.sha, 1)],
      ['alice', new ConeWriterPosition(a2.sha, 2)],
      ['ghost', new ConeWriterPosition('9'.repeat(40), 1)],
    ]));
    const known2 = new ConeFrontier(new Map([
      ['alice', new ConeWriterPosition(a1.sha, 1)],
      ['bob', new ConeWriterPosition(b1.sha, 1)],
    ]));
    const ctx = { lane: LANE, store, meteredFeed, admission: ReferenceAdmissionPolicy.CURRENT };
    const result = await verifyKnownFrontierAncestry(ctx, {
      activeFrontier: ConeFrontier.empty(),
      knownFrontiers: [undefined, known1, known2],
      tipsBefore: new Map([['alice', a3.sha], ['bob', b2.sha]]),
    });
    expect(result).toBeNull();
    expect(meteredFeed.usage().patchDecodes).toBe(0);
    expect(feed.ranges).toEqual([]);
    expect(verifySpy.mock.calls.map(([, writerId, range]) => `${writerId}:${range.fromSha}`)).toEqual([
      `alice:${a1.sha}`,
      `alice:${a2.sha}`,
      `bob:${b1.sha}`,
    ]);
  });
});

describe('Round 6 Baker Street probes (R-16: M-A-1a, M-A-1b, final-attempt T_1->T_2 rollback)', () => {
  it('M-A-1a & M-A-1b: detects T_2^(1) -> T_1^(2) rollback and force-fork across retry attempts', async () => {
    // M-A-1a: Attempt 1 sees T_1={alice:a1}, T_2={alice:a2}; before Attempt 2 T_1, alice rolls back a2 -> a1.
    const storeA = new InMemoryConeRecordStore();
    const feedA = new MemoryConeFeed(LANE);
    const a1 = pushPatch(feedA, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    let scansA = 0;
    let a2Sha = '';
    const origTipsA = feedA.writerTips.bind(feedA);
    vi.spyOn(feedA, 'writerTips').mockImplementation(async (lane) => {
      scansA += 1;
      if (scansA === 2) {
        const a2 = pushPatch(feedA, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
        a2Sha = a2.sha;
      } else if (scansA === 3) {
        // Roll alice back to a1 before Attempt 2's T_1!
        feedA.chains.set('alice', [a1]);
      }
      return await origTipsA(lane);
    });
    const resA = await new CurrentObservationAcquirer({ store: storeA, feed: feedA, scope: new LaneConeScope(LANE) }).acquire();
    expect(resA).toBeInstanceOf(ConeWriterDivergedObstruction);
    if (!(resA instanceof ConeWriterDivergedObstruction)) { throw new Error('expected diverged'); }
    expect(resA).toMatchObject({ writerId: 'alice', foldedSha: a2Sha, tipSha: a1.sha });

    // M-A-1b: Attempt 1 sees T_1={alice:a1}, T_2={alice:a2}; before Attempt 2 T_1, alice force-forks a2 -> a2_fork.
    const storeB = new InMemoryConeRecordStore();
    const feedB = new MemoryConeFeed(LANE);
    const ba1 = pushPatch(feedB, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const ba2Fork = new PatchEntry({
      patch: new Patch({ writer: 'alice', lamport: 3, context: { alice: 1 }, ops: [new NodeAdd('afork', new Dot('alice', 3))] }),
      sha: 'e'.repeat(40),
    });
    let scansB = 0;
    let ba2Sha = '';
    const origTipsB = feedB.writerTips.bind(feedB);
    vi.spyOn(feedB, 'writerTips').mockImplementation(async (lane) => {
      scansB += 1;
      if (scansB === 2) {
        const ba2 = pushPatch(feedB, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
        ba2Sha = ba2.sha;
      } else if (scansB === 3) {
        feedB.chains.set('alice', [ba1, ba2Fork]);
      }
      return await origTipsB(lane);
    });
    const resB = await new CurrentObservationAcquirer({ store: storeB, feed: feedB, scope: new LaneConeScope(LANE) }).acquire();
    expect(resB).toBeInstanceOf(ConeWriterDivergedObstruction);
    if (!(resB instanceof ConeWriterDivergedObstruction)) { throw new Error('expected diverged'); }
    expect(resB).toMatchObject({ writerId: 'alice', foldedSha: ba2Sha, tipSha: ba2Fork.sha });
  });

  it('fails closed immediately with ConeWriterDivergedObstruction on final-attempt T_1 -> T_2 rollback and covers observed-tip helpers', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const a2 = pushPatch(feed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
    let scans = 0;
    const origTips = feed.writerTips.bind(feed);
    vi.spyOn(feed, 'writerTips').mockImplementation(async (lane) => {
      scans += 1;
      if (scans === 2) {
        // Roll alice back a2 -> a1 between T_1 and T_2 on the sole/final attempt!
        feed.chains.set('alice', [a1]);
      }
      return await origTips(lane);
    });
    const res = await new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 1 });
    expect(res).toBeInstanceOf(ConeWriterDivergedObstruction);
    if (!(res instanceof ConeWriterDivergedObstruction)) { throw new Error('expected diverged'); }
    expect(res).toMatchObject({ writerId: 'alice', foldedSha: a2.sha, tipSha: a1.sha });

    // Direct helper coverage: recordObservedTips & verifyTipAdvanceAncestry (sorted multi-writer valid advance + unchanged/absent skip).
    const observed = new Map<string, Set<string>>();
    recordObservedTips(observed, new Map([['alice', a1.sha]]));
    recordObservedTips(observed, new Map([['alice', a2.sha]]));
    expect([...(observed.get('alice') ?? [])]).toEqual([a1.sha, a2.sha]);

    const helperFeed = new MemoryConeFeed(LANE);
    const ha1 = pushPatch(helperFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    const ha2 = pushPatch(helperFeed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('a2', new Dot('alice', 2))] }));
    const hb1 = pushPatch(helperFeed, new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }));
    const hb2 = pushPatch(helperFeed, new Patch({ writer: 'bob', lamport: 2, context: { bob: 2 }, ops: [new NodeAdd('b2', new Dot('bob', 2))] }));
    const hc1 = pushPatch(helperFeed, new Patch({ writer: 'carol', lamport: 1, context: { carol: 1 }, ops: [new NodeAdd('c1', new Dot('carol', 1))] }));
    const ctx = { lane: LANE, store, meteredFeed: helperFeed, admission: ReferenceAdmissionPolicy.CURRENT };
    expect(await verifyTipAdvanceAncestry(
      ctx,
      new Map([['bob', hb1.sha], ['alice', ha1.sha], ['carol', hc1.sha], ['gone', '0'.repeat(40)]]),
      new Map([['bob', hb2.sha], ['alice', ha2.sha], ['carol', hc1.sha]]),
    )).toBeNull();
  });
});
