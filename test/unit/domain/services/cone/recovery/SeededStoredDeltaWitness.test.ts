import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import PersistenceError from '../../../../../../src/domain/errors/PersistenceError.ts';
import ConeBasisHead from '../../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeFrontier from '../../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeFold from '../../../../../../src/domain/services/cone/ConeFold.ts';
import ConeIngest from '../../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeLaneBasis from '../../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeObstruction from '../../../../../../src/domain/services/cone/ConeObstruction.ts';
import ConeRecordKey from '../../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRecoveryObstruction from '../../../../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import ConeWriterPosition from '../../../../../../src/domain/services/cone/ConeWriterPosition.ts';
import LaneConeScope from '../../../../../../src/domain/services/cone/LaneConeScope.ts';
import CausalClosureWitness, {
  E_DERIVATION_CAUSAL_UNWITNESSED,
} from '../../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from '../../../../../../src/domain/services/cone/recovery/ConeDotPageUnavailableObstruction.ts';
import CurrentObservationAcquirer from '../../../../../../src/domain/services/cone/recovery/CurrentObservationAcquirer.ts';
import { foldAndWitnessStoredDelta } from '../../../../../../src/domain/services/cone/recovery/CurrentObservationDeltaFold.ts';
import { E_DERIVATION_DOT_REFUTED } from '../../../../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import ExactDotMembershipWitness from '../../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import HistoricalPatchUnavailableObstruction from '../../../../../../src/domain/services/cone/recovery/HistoricalPatchUnavailableObstruction.ts';
import {
  extendSeededStoredDelta,
  frontierDominatesAndAdvances,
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
    const stored = await seedStoredHead(store, feed);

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
    })).toThrow(ConeRecordError);
    try {
      unwitnessed.extendedWithBaseClocks({ baseClockCounters: new Map(), entries: [], frontier: ConeFrontier.empty() });
    } catch (error) {
      expect(error).toMatchObject({ code: E_DERIVATION_CAUSAL_UNWITNESSED });
    }

    // extendSeededStoredDelta obstruction branches: fold obstruction, dot-page unavailable, other ConeRecordError, base clock obstruction.
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('a1', new Dot('alice', 1))] }));
    pushPatch(feed, new Patch({ writer: 'dave', lamport: 1, context: { dave: 1 }, ops: [new NodeAdd('d1', new Dot('dave', 1))] }));
    const stored = await seedStoredHead(store, feed);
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
