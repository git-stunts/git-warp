import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import PersistenceError from '../../../../../../src/domain/errors/PersistenceError.ts';
import AttachmentKey from '../../../../../../src/domain/graph/AttachmentKey.ts';
import NodeRecord from '../../../../../../src/domain/graph/NodeRecord.ts';
import GraphIdentity from '../../../../../../src/domain/graph/reference/GraphIdentity.ts';
import OwnedReferenceActivation from '../../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import ConeBasisHead from '../../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeIngest from '../../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeObstruction from '../../../../../../src/domain/services/cone/ConeObstruction.ts';
import ConeRecoveryObstruction from '../../../../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import LaneConeScope from '../../../../../../src/domain/services/cone/LaneConeScope.ts';
import { E_DERIVATION_CAUSAL_GAP } from '../../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from '../../../../../../src/domain/services/cone/recovery/ConeDotPageUnavailableObstruction.ts';
import CurrentObservationAcquirer from '../../../../../../src/domain/services/cone/recovery/CurrentObservationAcquirer.ts';
import { foldAndWitnessStoredDelta } from '../../../../../../src/domain/services/cone/recovery/CurrentObservationDeltaFold.ts';
import { E_DERIVATION_DOT_REFUTED } from '../../../../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import ExactDotMembershipWitness from '../../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import HistoricalPatchUnavailableObstruction from '../../../../../../src/domain/services/cone/recovery/HistoricalPatchUnavailableObstruction.ts';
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

    // 2. Base writer with zero clock (dave only had property patch, no dots, context {}) referenced by eve -> torn causal gap.
    const zeroStore = new InMemoryConeRecordStore();
    const zeroFeed = new MemoryConeFeed(LANE);
    pushPatch(zeroFeed, new Patch({
      writer: 'dave', lamport: 1, context: {},
      ops: [new NodePropSet('n1', 'd', 'only-prop')],
    }));
    await seedStoredHead(zeroStore, zeroFeed);
    pushPatch(zeroFeed, new Patch({
      writer: 'eve', lamport: 2, context: { dave: 1 },
      ops: [new NodePropSet('n1', 'e', 'needs-dave')],
    }));
    await expect(new CurrentObservationAcquirer({ store: zeroStore, feed: zeroFeed, scope: new LaneConeScope(LANE) }).acquire({ maxAttempts: 1 }))
      .rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });

    // 3. Base patchAt unavailable -> HistoricalPatchUnavailableObstruction; inconsistent -> ConeRecoveryObstruction.
    const ctx = { lane: LANE, store, meteredFeed: feed, admission: OPEN_ADMISSION };
    const tips = await feed.writerTips(LANE);
    const unavailableEvt = new EventId(2, 'alice', stored.basis.frontier.position('alice')?.sha ?? 'a'.repeat(40), 0);
    vi.spyOn(feed, 'patchAt').mockResolvedValueOnce(new ConeRecoveryObstruction(unavailableEvt, 'unavailable'));
    expect(await foldAndWitnessStoredDelta(ctx, stored, tips)).toBeInstanceOf(HistoricalPatchUnavailableObstruction);

    vi.spyOn(feed, 'patchAt').mockResolvedValueOnce(new ConeRecoveryObstruction(unavailableEvt, 'inconsistent'));
    const inconsistent = await foldAndWitnessStoredDelta(ctx, stored, tips);
    expect(inconsistent).toBeInstanceOf(ConeRecoveryObstruction);

    // 4. Missing dot page during BaseClockInspector.maxOwnedDotCounterOnPages -> ConeDotPageUnavailableObstruction; other error rethrows.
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
    expect(await foldAndWitnessStoredDelta(ctx, stored, tips)).toBeInstanceOf(ConeDotPageUnavailableObstruction);
    vi.restoreAllMocks();

    reads = 0;
    vi.spyOn(store, 'readRecords').mockImplementation(async (root, keys) => {
      reads += 1;
      if (reads === 5) {
        throw new PersistenceError('io error', PersistenceError.E_REF_IO);
      }
      return await origRead(root, keys);
    });
    await expect(foldAndWitnessStoredDelta(ctx, stored, tips)).rejects.toMatchObject({ code: PersistenceError.E_REF_IO });
    vi.restoreAllMocks();

    // 5. Missing dot page during ExactDotMembershipWitness -> ConeDotPageUnavailableObstruction; other ConeRecordError rethrows.
    vi.spyOn(ExactDotMembershipWitness, 'fromGenesis').mockRejectedValueOnce(
      new ConeRecordError('dot page missing', { code: E_CONE_DOT_PAGE_UNAVAILABLE }),
    );
    expect(await foldAndWitnessStoredDelta(ctx, stored, tips)).toBeInstanceOf(ConeDotPageUnavailableObstruction);

    vi.spyOn(ExactDotMembershipWitness, 'fromGenesis').mockRejectedValueOnce(
      new ConeRecordError('other record error', { code: 'E_CONE_RECORD_CORRUPT' }),
    );
    await expect(foldAndWitnessStoredDelta(ctx, stored, tips)).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });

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

    // Fold returning ConeRecoveryObstruction('unavailable') is classified as HistoricalPatchUnavailableObstruction.
    const foldModule = await import('../../../../../../src/domain/services/cone/ConeFold.ts');
    vi.spyOn(foldModule.default, 'fold').mockResolvedValueOnce(new ConeRecoveryObstruction(unavailableEvt, 'unavailable'));
    expect(await foldAndWitnessStoredDelta(foldCtx, foldStored, foldTips)).toBeInstanceOf(HistoricalPatchUnavailableObstruction);
  });
});
