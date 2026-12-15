import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import PersistenceError from '../../../../../../src/domain/errors/PersistenceError.ts';
import AttachmentKey from '../../../../../../src/domain/graph/AttachmentKey.ts';
import NodeRecord from '../../../../../../src/domain/graph/NodeRecord.ts';
import GraphIdentity from '../../../../../../src/domain/graph/reference/GraphIdentity.ts';
import OwnedReferenceActivation from '../../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import CapturedConeBasis from '../../../../../../src/domain/services/cone/CapturedConeBasis.ts';
import ConeBasis from '../../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeIngest from '../../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeObstruction from '../../../../../../src/domain/services/cone/ConeObstruction.ts';
import ConeRecordKey from '../../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRecoveryObstruction from '../../../../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import LaneConeScope from '../../../../../../src/domain/services/cone/LaneConeScope.ts';
import StoredConeBasis from '../../../../../../src/domain/services/cone/StoredConeBasis.ts';
import { inspectReferencedBaseClocks } from '../../../../../../src/domain/services/cone/recovery/BaseClockInspector.ts';
import CapturedWorldlineAcquirer from '../../../../../../src/domain/services/cone/recovery/CapturedWorldlineAcquirer.ts';
import { E_DERIVATION_CAUSAL_GAP } from '../../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from '../../../../../../src/domain/services/cone/recovery/ConeDotPageUnavailableObstruction.ts';
import CurrentObservationAcquirer from '../../../../../../src/domain/services/cone/recovery/CurrentObservationAcquirer.ts';
import {
  foldAcquisitionDelta,
  foldAndWitnessStoredDelta,
} from '../../../../../../src/domain/services/cone/recovery/CurrentObservationDeltaFold.ts';
import { E_DERIVATION_DOT_REFUTED } from '../../../../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import DotPageAwareRecordStore from '../../../../../../src/domain/services/cone/recovery/DotPageAwareRecordStore.ts';
import ExactDotMembershipWitness from '../../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import HistoricalPatchUnavailableObstruction from '../../../../../../src/domain/services/cone/recovery/HistoricalPatchUnavailableObstruction.ts';
import nodeCrypto from '../../../../../../src/infrastructure/adapters/NodeCryptoSingleton.ts';
import ReferenceAdmissionPolicy from '../../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../../src/domain/types/ops/NodeRemove.ts';
import ReferenceAttach from '../../../../../../src/domain/types/ops/ReferenceAttach.ts';
import { EventId } from '../../../../../../src/domain/utils/EventId.ts';
import { owned } from '../../../../../helpers/graphReferenceFixtures.ts';
import InMemoryConeRecordStore from '../../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';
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

async function seedStoredHead(store: InMemoryConeRecordStore, feed: MemoryConeFeed, admission = ReferenceAdmissionPolicy.CURRENT) {
  await new ConeIngest({ store, feed, scope: new LaneConeScope(LANE), admission }).advance();
  const stored = await store.readBasis(ConeBasisHead.forLane(LANE));
  if (stored === null) { throw new Error('expected stored head'); }
  return stored;
}

function stripWitness(stored: StoredConeBasis): StoredConeBasis {
  return new StoredConeBasis(
    new ConeBasis(stored.basis.root, stored.basis.frontier, stored.basis.ownedReferences, null),
    stored.revision,
  );
}

describe('Cold-start cone/head witnessed delta fold & BaseClockInspector (#1484 R-1)', () => {
  it('M-A-1: refuses torn-causal-gap delta over existing cone/head without publishing cone/head', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    const initial = await seedStoredHead(store, feed);

    // Bob references alice:2 (torn causal gap — alice only has 1) and also references an absent writer carol:1.
    pushPatch(feed, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 2, bob: 1, carol: 1 },
      ops: [new NodeAdd('n2', new Dot('bob', 1))],
    }));

    const acquirer = new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) });
    await expect(acquirer.acquire({ maxAttempts: 2 })).rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });
    expect((await store.readBasis(ConeBasisHead.forLane(LANE)))?.revision).toBe(initial.revision);
  });

  it('M-A-2: immediately refuses positively-refuted dot in delta over existing cone/head without publishing cone/head', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 2 },
      ops: [new NodeAdd('n1', new Dot('alice', 2))],
    }));
    const initial = await seedStoredHead(store, feed);

    // Bob removes alice:1 which alice never minted (alice already reached counter 2 in stored base).
    pushPatch(feed, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 2 },
      ops: [new NodeRemove('n1', ['alice:1'])],
    }));

    const acquirer = new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) });
    await expect(acquirer.acquire({ maxAttempts: 3 })).rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });
    expect((await store.readBasis(ConeBasisHead.forLane(LANE)))?.revision).toBe(initial.revision);
  });

  it('witnesses property-only base tips via ConeDotPage, handles EdgeAdd/ReferenceAttach minted clocks, and classifies obstructions', async () => {
    // 1. Property-only tip patch (context: {}) on alice whose earlier patch minted alice:1 -> witnessed via ConeDotPage!
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    pushPatch(feed, new Patch({
      writer: 'alice', lamport: 1, context: {},
      ops: [
        new NodeAdd('n1', new Dot('alice', 1)),
        new NodeAdd('n2', new Dot('alice', 2)),
        new EdgeAdd({ from: 'n1', to: 'n2', label: 'links', dot: new Dot('alice', 3) }),
      ],
    }));
    // Property-only tip with empty context so tipClock is 0 and ConeDotPage supplies counter 3.
    pushPatch(feed, new Patch({
      writer: 'alice', lamport: 2, context: {},
      ops: [new NodePropSet('n1', 'v', 'prop-only')],
    }));
    // Also add carol with ReferenceAttach minted dot at tip, and dave with only a property patch (clock 0).
    pushPatch(feed, new Patch({
      writer: 'carol', lamport: 1, context: {},
      ops: [
        new NodeAdd('c1', new Dot('carol', 1)),
        new ReferenceAttach({
          graph: new GraphIdentity(LANE),
          owner: NodeRecord.fromLegacyNodeId('c1'),
          slot: new AttachmentKey('child'),
          reference: owned('team/child'),
          observed: ['carol:1'],
          dots: [new Dot('carol', 2)],
        }),
      ],
    }));
    pushPatch(feed, new Patch({
      writer: 'dave', lamport: 1, context: {},
      ops: [new NodePropSet('n1', 'd', 'empty-clock')],
    }));
    const stored = await seedStoredHead(store, feed, OPEN_ADMISSION);

    // Bob references alice:3 (satisfied via ConeDotPage!), carol:2 (satisfied via ReferenceAttach at tip!), and alice:2 (multi-counter).
    pushPatch(feed, new Patch({
      writer: 'bob', lamport: 3, context: { alice: 3, carol: 2, bob: 1 },
      ops: [new NodeAdd('b1', new Dot('bob', 1)), new NodeRemove('n1', ['alice:1'])],
    }));
    // Also a second patch from bob with lower self-clock to exercise collectDeltaSelfClocks max branch.
    pushPatch(feed, new Patch({
      writer: 'bob', lamport: 4, context: { alice: 2 },
      ops: [new NodePropSet('b1', 'k', 'v')],
    }));

    const acquirer = new CurrentObservationAcquirer({
      store, feed, scope: new LaneConeScope(LANE), admission: OPEN_ADMISSION,
    });
    const acquired = await acquirer.acquire();
    expect(acquired).not.toBeInstanceOf(ConeObstruction);
    if (acquired instanceof ConeObstruction) { throw new Error('expected observation'); }
    expect(acquired.witness?.causalClosure.isClosed).toBe(true);

    // 2. Base writer with zero clock (dave only had property patch at L1, no dots, context {}) referenced beyond L1 by eve -> torn causal gap.
    const zeroStore = new InMemoryConeRecordStore();
    const zeroFeed = new MemoryConeFeed(LANE);
    pushPatch(zeroFeed, new Patch({
      writer: 'dave', lamport: 1, context: {},
      ops: [new NodePropSet('n1', 'd', 'only-prop')],
    }));
    await seedStoredHead(zeroStore, zeroFeed);
    pushPatch(zeroFeed, new Patch({
      writer: 'eve', lamport: 2, context: { dave: 2 },
      ops: [new NodePropSet('n1', 'e', 'needs-dave-2')],
    }));
    await expect(new CurrentObservationAcquirer({ store: zeroStore, feed: zeroFeed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 1 }))
      .rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });

    // 3. Fallback unwitnessed base (witness === null): base patchAt unavailable -> HistoricalPatchUnavailableObstruction; inconsistent -> ConeRecoveryObstruction.
    const unwitnessedStored = stripWitness(stored);
    const ctx = { lane: LANE, store, meteredFeed: feed, admission: OPEN_ADMISSION };
    const tips = await feed.writerTips(LANE);
    const unavailableEvt = new EventId(2, 'alice', stored.basis.frontier.position('alice')?.sha ?? 'a'.repeat(40), 0);
    vi.spyOn(feed, 'patchAt').mockResolvedValueOnce(new ConeRecoveryObstruction(unavailableEvt, 'unavailable'));
    expect(await foldAndWitnessStoredDelta(ctx, unwitnessedStored, tips)).toBeInstanceOf(HistoricalPatchUnavailableObstruction);

    vi.spyOn(feed, 'patchAt').mockResolvedValueOnce(new ConeRecoveryObstruction(unavailableEvt, 'inconsistent'));
    const inconsistent = await foldAndWitnessStoredDelta(ctx, unwitnessedStored, tips);
    expect(inconsistent).toBeInstanceOf(ConeRecoveryObstruction);

    // 4. Missing dot page during BaseClockInspector.maxOwnedDotCounterOnPages (unwitnessed fallback) -> ConeDotPageUnavailableObstruction; other error rethrows.
    const origRead = store.readRecords.bind(store);
    let reads = 0;
    vi.spyOn(store, 'readRecords').mockImplementation(async (root, keys) => {
      reads += 1;
      // Let fold + ExactDotMembershipWitness succeed, fail on BaseClockInspector's dot page lookup.
      if (reads === 5) {
        throw new PersistenceError('missing base dot page', PersistenceError.E_MISSING_OBJECT);
      }
      return await origRead(root, keys);
    });
    expect(await foldAndWitnessStoredDelta(ctx, unwitnessedStored, tips)).toBeInstanceOf(ConeDotPageUnavailableObstruction);
    vi.restoreAllMocks();

    reads = 0;
    vi.spyOn(store, 'readRecords').mockImplementation(async (root, keys) => {
      reads += 1;
      if (reads === 5) {
        throw new PersistenceError('io error', PersistenceError.E_REF_IO);
      }
      return await origRead(root, keys);
    });
    await expect(foldAndWitnessStoredDelta(ctx, unwitnessedStored, tips)).rejects.toMatchObject({ code: PersistenceError.E_REF_IO });
    vi.restoreAllMocks();

    // 5. Missing dot page during ExactDotMembershipWitness (unwitnessed fallback) -> ConeDotPageUnavailableObstruction; other ConeRecordError rethrows.
    vi.spyOn(ExactDotMembershipWitness, 'fromGenesis').mockRejectedValueOnce(
      new ConeRecordError('dot page missing', { code: E_CONE_DOT_PAGE_UNAVAILABLE }),
    );
    expect(await foldAndWitnessStoredDelta(ctx, unwitnessedStored, tips)).toBeInstanceOf(ConeDotPageUnavailableObstruction);

    vi.spyOn(ExactDotMembershipWitness, 'fromGenesis').mockRejectedValueOnce(
      new ConeRecordError('other record error', { code: 'E_CONE_RECORD_CORRUPT' }),
    );
    await expect(foldAndWitnessStoredDelta(ctx, unwitnessedStored, tips)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });

    // 5b. Persisted-witness delta extension propagates witness obstructions cleanly.
    vi.spyOn(ExactDotMembershipWitness.prototype, 'extended').mockRejectedValueOnce(
      new ConeRecordError('persisted witness missing page', { code: E_CONE_DOT_PAGE_UNAVAILABLE }),
    );
    expect(await foldAndWitnessStoredDelta(ctx, stored, tips)).toBeInstanceOf(ConeDotPageUnavailableObstruction);

    // 6. Missing dot page during foldOneEntry -> ConeDotPageUnavailableObstruction; non-missing / non-dot-page PersistenceError rethrows.
    const foldStore = new InMemoryConeRecordStore();
    const foldFeed = new MemoryConeFeed(LANE);
    pushPatch(foldFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    const foldStored = await seedStoredHead(foldStore, foldFeed);
    pushPatch(foldFeed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 1 }, ops: [new NodeRemove('n1', ['alice:1'])] }));
    const foldTips = await foldFeed.writerTips(LANE);
    const foldCtx = { lane: LANE, store: foldStore, meteredFeed: foldFeed, admission: ReferenceAdmissionPolicy.CURRENT };

    vi.spyOn(foldStore, 'readRecords')
      .mockRejectedValueOnce(new PersistenceError('missing dot', PersistenceError.E_MISSING_OBJECT))
      .mockRejectedValueOnce(new PersistenceError('missing dot probe', PersistenceError.E_MISSING_OBJECT));
    expect(await foldAndWitnessStoredDelta(foldCtx, foldStored, foldTips)).toBeInstanceOf(ConeDotPageUnavailableObstruction);

    // Probe succeeds (not a dot page missing) -> original PersistenceError rethrows.
    vi.spyOn(foldStore, 'readRecords')
      .mockRejectedValueOnce(new PersistenceError('missing non-dot', PersistenceError.E_MISSING_OBJECT));
    await expect(foldAndWitnessStoredDelta(foldCtx, foldStored, foldTips)).rejects.toMatchObject({ code: PersistenceError.E_MISSING_OBJECT });

    // Probe throws non-E_MISSING_OBJECT -> probe error rethrows.
    vi.spyOn(foldStore, 'readRecords')
      .mockRejectedValueOnce(new PersistenceError('missing dot', PersistenceError.E_MISSING_OBJECT))
      .mockRejectedValueOnce(new PersistenceError('probe io', PersistenceError.E_REF_IO));
    await expect(foldAndWitnessStoredDelta(foldCtx, foldStored, foldTips)).rejects.toMatchObject({ code: PersistenceError.E_REF_IO });

    // Non-E_MISSING_OBJECT in foldOneEntry -> rethrows immediately.
    vi.spyOn(foldStore, 'readRecords').mockRejectedValueOnce(new PersistenceError('io fail', PersistenceError.E_REF_IO));
    await expect(foldAndWitnessStoredDelta(foldCtx, foldStored, foldTips)).rejects.toMatchObject({ code: PersistenceError.E_REF_IO });

    // Non-PersistenceError in foldOneEntry -> rethrows immediately.
    vi.spyOn(foldStore, 'readRecords').mockRejectedValueOnce(new Error('unexpected fold error'));
    await expect(foldAndWitnessStoredDelta(foldCtx, foldStored, foldTips)).rejects.toThrow('unexpected fold error');

    // Patch with zero dot pages (property-only) throwing E_MISSING_OBJECT -> probeMissingDotPages returns null and rethrows.
    const propStore = new InMemoryConeRecordStore();
    const propFeed = new MemoryConeFeed(LANE);
    pushPatch(propFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    const propStored = await seedStoredHead(propStore, propFeed);
    pushPatch(propFeed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 1 }, ops: [new NodePropSet('n1', 'k', 'v')] }));
    vi.spyOn(propStore, 'readRecords').mockRejectedValueOnce(new PersistenceError('missing node', PersistenceError.E_MISSING_OBJECT));
    await expect(foldAndWitnessStoredDelta(
      { lane: LANE, store: propStore, meteredFeed: propFeed, admission: ReferenceAdmissionPolicy.CURRENT },
      propStored,
      await propFeed.writerTips(LANE),
    )).rejects.toMatchObject({ code: PersistenceError.E_MISSING_OBJECT });

    // Fold returning ConeRecoveryObstruction('unavailable') is classified as HistoricalPatchUnavailableObstruction (both persisted & unwitnessed fallback).
    const foldModule = await import('../../../../../../src/domain/services/cone/ConeFold.ts');
    vi.spyOn(foldModule.default, 'fold').mockResolvedValueOnce(new ConeRecoveryObstruction(unavailableEvt, 'unavailable'));
    expect(await foldAndWitnessStoredDelta(foldCtx, foldStored, foldTips)).toBeInstanceOf(HistoricalPatchUnavailableObstruction);
    vi.spyOn(foldModule.default, 'fold').mockResolvedValueOnce(new ConeRecoveryObstruction(unavailableEvt, 'unavailable'));
    expect(await foldAndWitnessStoredDelta(foldCtx, stripWitness(foldStored), foldTips)).toBeInstanceOf(HistoricalPatchUnavailableObstruction);
  });

  it('catches dynamic cross-page missing ConeDotPage across delta fold, CurrentObservationAcquirer, CapturedWorldlineAcquirer, and DotPageAwareRecordStore composition (#1484 R-26/R-27)', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    // Base cone/head has edge e1 with alice:300 on dot page 1 (> 256).
    const a1 = new PatchEntry({
      sha: '1'.repeat(40),
      patch: new Patch({
        writer: 'alice', lamport: 1, context: { alice: 300 },
        ops: [
          new NodeAdd('n1', new Dot('alice', 298)),
          new NodeAdd('n2', new Dot('alice', 299)),
          new EdgeAdd({ from: 'n1', to: 'n2', label: 'rel', dot: new Dot('alice', 300) }),
        ],
      }),
    });
    // Delta a2 adds the same edge with alice:1 (dot page 0), so ConeSelectionIndexer.otherHolders dynamically reads missing page 1.
    const a2 = new PatchEntry({
      sha: '2'.repeat(40),
      patch: new Patch({
        writer: 'alice', lamport: 2, context: { alice: 300 },
        ops: [new EdgeAdd({ from: 'n1', to: 'n2', label: 'rel', dot: new Dot('alice', 1) })],
      }),
    });
    feed.chains.set('alice', [a1]);
    const h0 = await seedStoredHead(store, feed);
    feed.chains.set('alice', [a1, a2]);

    const page1EdgeKey = ConeRecordKey.forDotPage('edge', 'alice', 1).toString();
    const origRead = store.readRecords.bind(store);
    const readSpy = vi.spyOn(store, 'readRecords').mockImplementation(async (root, keys) => {
      if (keys.some((key) => key.toString() === page1EdgeKey)) {
        throw new PersistenceError('missing dynamic page-1 dot blob', PersistenceError.E_MISSING_OBJECT);
      }
      return await origRead(root, keys);
    });
    try {
      const tips = new Map([['alice', a2.sha]]);
      const ctx = { lane: LANE, store, meteredFeed: feed, admission: ReferenceAdmissionPolicy.CURRENT };

      // 1a. CurrentObservationDeltaFold returns ConeDotPageUnavailableObstruction instead of leaking PersistenceError.
      const deltaOutcome = await foldAndWitnessStoredDelta(ctx, h0, tips);
      expect(deltaOutcome).toBeInstanceOf(ConeDotPageUnavailableObstruction);
      if (deltaOutcome instanceof ConeDotPageUnavailableObstruction) {
        expect(deltaOutcome.code).toBe(E_CONE_DOT_PAGE_UNAVAILABLE);
        expect(deltaOutcome.detail).toContain('missing dynamic page-1 dot blob');
      }

      // 1b. CurrentObservationAcquirer returns ConeDotPageUnavailableObstruction without advancing cone/head.
      const obsOutcome = await new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) }).acquire();
      expect(obsOutcome).toBeInstanceOf(ConeDotPageUnavailableObstruction);
      expect((await store.readBasis(ConeBasisHead.forLane(LANE)))?.revision).toBe(h0.revision);

      // 1c. CapturedWorldlineAcquirer returns ConeDotPageUnavailableObstruction without advancing cone/head.
      const cap = await CapturedConeBasis.of(nodeCrypto, LANE, { seedRevision: h0.revision, tips });
      const capOutcome = await new CapturedWorldlineAcquirer({ lane: LANE, store, feed }).acquire(cap);
      expect(capOutcome).toBeInstanceOf(ConeDotPageUnavailableObstruction);
      expect((await store.readBasis(ConeBasisHead.forLane(LANE)))?.revision).toBe(h0.revision);

      // 3a. Composing DotPageAwareRecordStore directly with CurrentObservationAcquirer settles cleanly as ConeDotPageUnavailableObstruction.
      const wrappedStore = new DotPageAwareRecordStore(store);
      const wrappedObs = await new CurrentObservationAcquirer({
        store: wrappedStore, feed, scope: new LaneConeScope(LANE),
      }).acquire();
      expect(wrappedObs).toBeInstanceOf(ConeDotPageUnavailableObstruction);

      // 3b. Composing DotPageAwareRecordStore directly with BaseClockInspector settles cleanly as ConeDotPageUnavailableObstruction (R-27).
      const bobDelta = new PatchEntry({
        sha: '3'.repeat(40),
        patch: new Patch({ writer: 'bob', lamport: 3, context: { alice: 300, bob: 1 }, ops: [new NodeAdd('b1', new Dot('bob', 1))] }),
      });
      const inspectOutcome = await inspectReferencedBaseClocks(
        { lane: LANE, store: wrappedStore, meteredFeed: feed },
        { baseFrontier: h0.basis.frontier, root: h0.basis.root, entries: [bobDelta], dotMembership: ExactDotMembershipWitness.unwitnessed() },
      );
      expect(inspectOutcome).toBeInstanceOf(ConeDotPageUnavailableObstruction);

      // Non-E_CONE_DOT_PAGE_UNAVAILABLE ConeRecordError and unexpected plain Error in BaseClockInspector still propagate unchanged.
      const corruptSpy = vi.spyOn(DotPageAwareRecordStore.prototype, 'readRecords')
        .mockRejectedValueOnce(new ConeRecordError('corrupt dot page', { code: 'E_CONE_RECORD_CORRUPT' }))
        .mockRejectedValueOnce(new Error('unexpected inspector boom'));
      try {
        await expect(inspectReferencedBaseClocks(
          { lane: LANE, store: wrappedStore, meteredFeed: feed },
          { baseFrontier: h0.basis.frontier, root: h0.basis.root, entries: [bobDelta], dotMembership: ExactDotMembershipWitness.unwitnessed() },
        )).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
        await expect(inspectReferencedBaseClocks(
          { lane: LANE, store: wrappedStore, meteredFeed: feed },
          { baseFrontier: h0.basis.frontier, root: h0.basis.root, entries: [bobDelta], dotMembership: ExactDotMembershipWitness.unwitnessed() },
        )).rejects.toThrow('unexpected inspector boom');
      } finally {
        corruptSpy.mockRestore();
      }
    } finally {
      readSpy.mockRestore();
    }
  });

  it('witnesses unwitnessed cold-start cone/head when behind.length === 0 across empty, healthy, gapped, refuted, and obstructed bases (#1484 R-32)', async () => {
    // 1. Empty stored head (both persisted-witness and unwitnessed fallback): 0 patchAt / 0 patchesAfter, returns closed/verified seed.
    const emptyStore = new InMemoryConeRecordStore();
    const emptyFeed = new MemoryConeFeed(LANE);
    const emptyStored = emptyStore.forceHead(ConeBasisHead.forLane(LANE));
    const emptyPatchAt = vi.spyOn(emptyFeed, 'patchAt');
    const emptyRes = await foldAndWitnessStoredDelta(
      { lane: LANE, store: emptyStore, meteredFeed: emptyFeed, admission: ReferenceAdmissionPolicy.CURRENT },
      emptyStored, new Map(),
    );
    expect(emptyRes).not.toBeInstanceOf(ConeObstruction);
    if (!(emptyRes instanceof ConeObstruction)) {
      expect(emptyRes.seed?.witness.causalClosure.isClosed).toBe(true);
      expect(emptyRes.stored).toBe(emptyStored);
    }
    const emptyFallback = await foldAndWitnessStoredDelta(
      { lane: LANE, store: emptyStore, meteredFeed: emptyFeed, admission: ReferenceAdmissionPolicy.CURRENT },
      stripWitness(emptyStored), new Map(),
    );
    expect(emptyFallback).not.toBeInstanceOf(ConeObstruction);
    expect(emptyPatchAt).not.toHaveBeenCalled();

    // 2. Healthy cold-start cone/head populated by ConeIngest: O(1) witness evaluation with 0 patchAt, 0 patchesAfter, 0 dot-page reads (#1501).
    const okStore = new InMemoryConeRecordStore();
    const okFeed = new MemoryConeFeed(LANE);
    pushPatch(okFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    await seedStoredHead(okStore, okFeed);
    okFeed.ranges.length = 0;
    const okPatchAt = vi.spyOn(okFeed, 'patchAt');
    const okReadRecords = vi.spyOn(okStore, 'readRecords');
    const okAcquirer = new CurrentObservationAcquirer({ store: okStore, feed: okFeed, scope: new LaneConeScope(LANE) });
    const firstRead = await okAcquirer.acquire();
    expect(firstRead).not.toBeInstanceOf(ConeObstruction);
    expect(okFeed.ranges).toEqual([]);
    expect(okPatchAt).not.toHaveBeenCalled();
    expect(okReadRecords).not.toHaveBeenCalled();
    const secondRead = await okAcquirer.acquire();
    expect(secondRead).not.toBeInstanceOf(ConeObstruction);
    expect(okPatchAt).not.toHaveBeenCalled();

    // 3. Cold-start cone/head already containing a torn causal gap (populated by ConeIngest) -> E_DERIVATION_CAUSAL_GAP on both acquirers.
    const gapStore = new InMemoryConeRecordStore();
    const gapFeed = new MemoryConeFeed(LANE);
    const ga1 = pushPatch(gapFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    const gb1 = pushPatch(gapFeed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 2, bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1))] }));
    const gapHead = await seedStoredHead(gapStore, gapFeed);
    await expect(new CurrentObservationAcquirer({ store: gapStore, feed: gapFeed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });
    const gapCap = await CapturedConeBasis.of(nodeCrypto, LANE, { seedRevision: gapHead.revision, tips: new Map([['alice', ga1.sha], ['bob', gb1.sha]]) });
    await expect(new CapturedWorldlineAcquirer({ lane: LANE, store: gapStore, feed: gapFeed }).acquire(gapCap))
      .rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });

    // 4. Cold-start cone/head already containing a positively refuted dot -> E_DERIVATION_DOT_REFUTED on both acquirers.
    const refStore = new InMemoryConeRecordStore();
    const refFeed = new MemoryConeFeed(LANE);
    const ra1 = pushPatch(refFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 2 }, ops: [new NodeAdd('n1', new Dot('alice', 2))] }));
    const rb1 = pushPatch(refFeed, new Patch({ writer: 'bob', lamport: 2, context: { alice: 2 }, ops: [new NodeRemove('n1', ['alice:1'])] }));
    const refHead = await seedStoredHead(refStore, refFeed);
    await expect(new CurrentObservationAcquirer({ store: refStore, feed: refFeed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 2 }))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });
    const refCap = await CapturedConeBasis.of(nodeCrypto, LANE, { seedRevision: refHead.revision, tips: new Map([['alice', ra1.sha], ['bob', rb1.sha]]) });
    await expect(new CapturedWorldlineAcquirer({ lane: LANE, store: refStore, feed: refFeed }).acquire(refCap))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });

    // 5. Unwitnessed fallback (witness === null): healthy tip patchAt (1 call) + unavailable tip patchAt -> HistoricalPatchUnavailableObstruction.
    const head = await okStore.readBasis(ConeBasisHead.forLane(LANE));
    if (head === null) { throw new Error('expected head'); }
    const unwitnessedHead = stripWitness(head);
    const fallbackOk = await foldAndWitnessStoredDelta(
      { lane: LANE, store: okStore, meteredFeed: okFeed, admission: ReferenceAdmissionPolicy.CURRENT },
      unwitnessedHead, await okFeed.writerTips(LANE),
    );
    expect(fallbackOk).not.toBeInstanceOf(ConeObstruction);
    expect(okPatchAt).toHaveBeenCalledTimes(1);

    const unavailSpy = vi.spyOn(okFeed, 'patchAt').mockResolvedValueOnce(
      new ConeRecoveryObstruction(new EventId(1, 'alice', okFeed.chains.get('alice')?.[0]?.sha ?? 'a'.repeat(40), 0), 'unavailable'),
    );
    try {
      const obstructed = await foldAndWitnessStoredDelta(
        { lane: LANE, store: okStore, meteredFeed: okFeed, admission: ReferenceAdmissionPolicy.CURRENT },
        unwitnessedHead, await okFeed.writerTips(LANE),
      );
      expect(obstructed).toBeInstanceOf(HistoricalPatchUnavailableObstruction);
    } finally {
      unavailSpy.mockRestore();
    }
  });

  it('attaches ConeBasisWitness on non-worldline foldAcquisitionDelta, preserves null on unwitnessed fixtures, and propagates witness obstructions (F-1/BM-F-5)', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = pushPatch(feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    const ctx = { lane: LANE, store, meteredFeed: feed, admission: ReferenceAdmissionPolicy.CURRENT };

    // 1. Starting from ConeBasis.empty() (carries ConeBasisWitness.empty()): attaches updated ConeBasisWitness!
    const fromEmpty = await foldAcquisitionDelta(
      ctx, { baseBasis: ConeBasis.empty(), baseStored: null, reseeded: false }, new Map([['alice', a1.sha]]),
    );
    expect(fromEmpty).not.toBeInstanceOf(ConeObstruction);
    if (fromEmpty instanceof ConeObstruction) { throw new Error('expected delta result'); }
    expect(fromEmpty.basis.witness).not.toBeNull();
    expect(fromEmpty.basis.witness?.witnessedClockCounters.get('alice')).toBe(1);

    // 2. Starting from synthetic unwitnessed non-empty basis (witness === null): does NOT launder into non-null witness.
    const a2 = pushPatch(feed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('n2', new Dot('alice', 2))] }));
    const unwitnessedBase = new ConeBasis(fromEmpty.basis.root, fromEmpty.basis.frontier, fromEmpty.basis.ownedReferences, null);
    const fromUnwitnessed = await foldAcquisitionDelta(
      ctx, { baseBasis: unwitnessedBase, baseStored: null, reseeded: false }, new Map([['alice', a2.sha]]),
    );
    expect(fromUnwitnessed).not.toBeInstanceOf(ConeObstruction);
    if (fromUnwitnessed instanceof ConeObstruction) { throw new Error('expected unwitnessed delta'); }
    expect(fromUnwitnessed.basis.witness).toBeNull();

    // 3. Witness extension obstruction during non-worldline delta fold propagates cleanly.
    const extSpy = vi.spyOn(ExactDotMembershipWitness.prototype, 'extended').mockRejectedValueOnce(
      new ConeRecordError('missing strand dot page', { code: E_CONE_DOT_PAGE_UNAVAILABLE }),
    );
    try {
      const obstructed = await foldAcquisitionDelta(
        ctx, { baseBasis: fromEmpty.basis, baseStored: null, reseeded: false }, new Map([['alice', a2.sha]]),
      );
      expect(obstructed).toBeInstanceOf(ConeDotPageUnavailableObstruction);
    } finally {
      extSpy.mockRestore();
    }
  });
});
