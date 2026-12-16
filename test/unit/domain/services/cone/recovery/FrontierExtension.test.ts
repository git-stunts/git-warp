import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import ConeStoreUnavailableError from '../../../../../../src/domain/errors/ConeStoreUnavailableError.ts';
import DerivedBasisRebuildRequiredError from '../../../../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import PersistenceError from '../../../../../../src/domain/errors/PersistenceError.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../../../../src/domain/errors/RecoveryBudgetError.ts';
import ConeBasis from '../../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeFrontier from '../../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConePluralityReader from '../../../../../../src/domain/services/cone/ConePluralityReader.ts';
import ConeReader from '../../../../../../src/domain/services/cone/ConeReader.ts';
import ConeRecoveryObstruction from '../../../../../../src/domain/services/cone/ConeRecoveryObstruction.ts';
import ConeWriterPosition from '../../../../../../src/domain/services/cone/ConeWriterPosition.ts';
import CausalClosureWitness, {
  E_DERIVATION_CAUSAL_UNWITNESSED,
} from '../../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from '../../../../../../src/domain/services/cone/recovery/ConeDotPageUnavailableObstruction.ts';
import ExactDotMembershipWitness, {
  E_DERIVATION_DOT_UNWITNESSED,
} from '../../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import FrontierDerivationPlan from '../../../../../../src/domain/services/cone/recovery/FrontierDerivationPlan.ts';
import FrontierDerivationService from '../../../../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import HistoricalPatchUnavailableObstruction, {
  E_HISTORICAL_PATCH_UNAVAILABLE,
} from '../../../../../../src/domain/services/cone/recovery/HistoricalPatchUnavailableObstruction.ts';
import RecoveryBudgetTracker from '../../../../../../src/domain/services/cone/recovery/RecoveryBudgetTracker.ts';
import VerifiedDerivationRecord from '../../../../../../src/domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import WitnessedFrontierDerivation from '../../../../../../src/domain/services/cone/recovery/WitnessedFrontierDerivation.ts';
import ObservedWriteFrontier from '../../../../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../../../../src/domain/types/ObservedWriterHead.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../../src/domain/types/ops/NodeRemove.ts';
import { buildConeDerivationRef } from '../../../../../../src/domain/utils/ConeRefLayout.ts';
import { EventId } from '../../../../../../src/domain/utils/EventId.ts';
import { CborCodec } from '../../../../../../src/infrastructure/codecs/CborCodec.ts';
import ConeRecordCborCodec from '../../../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import InMemoryConeRecordStore from '../../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';
const RECORD_CODEC = new ConeRecordCborCodec(new CborCodec());

function normalizedRecords(store: InMemoryConeRecordStore, witnessed: WitnessedFrontierDerivation): ReadonlyArray<readonly [string, Uint8Array]> {
  return store.allRecords(witnessed.derivation.root)
    .map((entry) => [entry.key().toString(), RECORD_CODEC.encode(entry)] as const)
    .sort(([left], [right]) => left.localeCompare(right));
}

function seedTwentyOneWriters(feed: MemoryConeFeed): Readonly<{
  readonly writes20: readonly PatchEntry[];
  readonly w20: PatchEntry;
  readonly f20: ReadonlyMap<string, string>;
  readonly f21: ReadonlyMap<string, string>;
}> {
  const writes20: PatchEntry[] = [];
  for (let index = 0; index < 20; index += 1) {
    const writer = `w${String(index).padStart(2, '0')}`;
    const sha = `${(index + 1).toString(16).padStart(2, '0')}${'a'.repeat(38)}`;
    const entry = new PatchEntry({
      sha,
      patch: new Patch({
        writer,
        lamport: 2,
        context: { [writer]: 1 },
        ops: [
          new NodeAdd('task:hot', new Dot(writer, 1)),
          new NodePropSet('task:hot', 'status', `val-${String(index).padStart(2, '0')}`),
        ],
      }),
    });
    feed.chains.set(writer, [entry]);
    writes20.push(entry);
  }
  const top16 = writes20.slice(4);
  const w20Sha = `ff${'b'.repeat(38)}`;
  const w20 = new PatchEntry({
    sha: w20Sha,
    patch: new Patch({
      writer: 'w20',
      lamport: 10,
      context: {},
      ops: [new NodePropSet('task:hot', 'status', 'val-20-retires-top16')],
      observedFrontier: new ObservedWriteFrontier(
        LANE,
        top16.map((entry) => new ObservedWriterHead(entry.patch.writer, entry.sha, entry.patch.lamport)),
      ),
    }),
  });
  feed.chains.set('w20', [w20]);
  const f20 = new Map(writes20.map((entry) => [entry.patch.writer, entry.sha]));
  const f21 = new Map([...f20, ['w20', w20.sha]]);
  return { writes20, w20, f20, f21 };
}

describe('FrontierDerivationService.extendCoverage and bounded fail-closed recovery (#1483)', () => {
  it('folds only uncovered and advanced writer deltas, updates both witnesses, and matches fresh derivation', async () => {
    const store = new InMemoryConeRecordStore();
    const freshStore = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);

    const a1 = new PatchEntry({
      sha: '1'.repeat(40),
      patch: new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1)), new NodePropSet('n1', 'v', 'a1')] }),
    });
    const b1 = new PatchEntry({
      sha: '2'.repeat(40),
      patch: new Patch({ writer: 'bob', lamport: 1, context: { bob: 1 }, ops: [new NodeAdd('n2', new Dot('bob', 1)), new NodePropSet('n2', 'v', 'b1')] }),
    });
    feed.chains.set('alice', [a1]);
    feed.chains.set('bob', [b1]);

    const anchored = new Map<string, string>();
    const service = new FrontierDerivationService({
      lane: LANE,
      store,
      feed,
      anchorDerivation: async (id, stored) => {
        const ref = buildConeDerivationRef(LANE, id);
        anchored.set(ref, stored.revision);
        return ref;
      },
    });

    const f0 = new Map([['alice', a1.sha], ['bob', b1.sha]]);
    const h0 = await service.verifyWitnessedFrontier({ frontier: f0, derivationId: 'h0' });
    expect(h0).toBeInstanceOf(WitnessedFrontierDerivation);
    if (!(h0 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }

    // Advance alice and add dave (with remove referencing alice:1); bob remains unchanged.
    const a2 = new PatchEntry({
      sha: '3'.repeat(40),
      patch: new Patch({
        writer: 'alice',
        lamport: 2,
        context: { alice: 2 },
        ops: [new NodePropSet('n1', 'v', 'a2')],
        observedFrontier: new ObservedWriteFrontier(LANE, [new ObservedWriterHead('alice', a1.sha, 1)]),
      }),
    });
    const d1 = new PatchEntry({
      sha: '4'.repeat(40),
      patch: new Patch({
        writer: 'dave',
        lamport: 3,
        context: { alice: 2, dave: 1 },
        ops: [new NodeAdd('n3', new Dot('dave', 1)), new NodeRemove('n1', ['alice:1'])],
        observedFrontier: new ObservedWriteFrontier(LANE, [new ObservedWriterHead('alice', a2.sha, 2)]),
      }),
    });
    feed.chains.set('alice', [a1, a2]);
    feed.chains.set('dave', [d1]);

    feed.ranges.length = 0;
    const f1 = new Map([['alice', a2.sha], ['bob', b1.sha], ['dave', d1.sha]]);
    const callerOrder = ['dave', 'alice'];
    const snapshottedPlan = FrontierDerivationPlan.forExtend(
      { lane: LANE, store, feed, anchorDerivation: null },
      { predecessor: h0, frontier: f1, writerOrder: callerOrder },
    );
    callerOrder.reverse();
    expect(snapshottedPlan.writerOrder).toEqual(['dave', 'alice']);
    expect(snapshottedPlan.writersToFold().map(([writer]) => writer)).toEqual(['dave', 'alice']);

    const h1 = await service.extendCoverage({
      predecessor: h0,
      frontier: f1,
      derivationId: 'h1',
      writerOrder: ['dave', 'alice'],
      onBeforeFinalize: async () => {
        // Mutating caller Map during onBeforeFinalize must not corrupt the snapshotted target frontier.
        f1.set('bob', '9'.repeat(40));
      },
    });
    expect(h1).toBeInstanceOf(WitnessedFrontierDerivation);
    if (!(h1 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }

    // Only dave and alice (after a1) were queried — bob was skipped entirely.
    expect(feed.ranges).toEqual([
      { writerId: 'dave', fromSha: null, toSha: d1.sha },
      { writerId: 'alice', fromSha: a1.sha, toSha: a2.sha },
    ]);
    expect(h1.derivation.predecessorRevision).toBe(h0.derivation.revision);
    expect(h1.derivation.patchesValidated).toBe(2);
    expect(h1.derivation.derivationRef).toBe(buildConeDerivationRef(LANE, 'h1'));
    expect(anchored.get(buildConeDerivationRef(LANE, 'h1'))).toBe(h1.derivation.revision);
    expect(h1.causalClosure.status).toBe('closed');
    expect(h1.dotMembership.status).toBe('verified');
    expect(h1.dotMembership.pagesRead).toBe(2);

    const fresh = await new FrontierDerivationService({ lane: LANE, store: freshStore, feed }).verifyWitnessedFrontier({
      frontier: new Map([['alice', a2.sha], ['bob', b1.sha], ['dave', d1.sha]]),
    });
    expect(fresh).toBeInstanceOf(WitnessedFrontierDerivation);
    if (!(fresh instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    expect(normalizedRecords(store, h1)).toEqual(normalizedRecords(freshStore, fresh));

    // Extending to the identical frontier decodes zero patches and links predecessorRevision.
    feed.ranges.length = 0;
    const same = await service.extendCoverage({
      predecessor: h1,
      frontier: new Map([['alice', a2.sha], ['bob', b1.sha], ['dave', d1.sha]]),
    });
    expect(same).toBeInstanceOf(WitnessedFrontierDerivation);
    if (!(same instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    expect(feed.ranges).toEqual([]);
    expect(same.derivation.patchesValidated).toBe(0);
    expect(same.derivation.predecessorRevision).toBe(h1.derivation.revision);
  });

  it('enforces all fail-closed extendCoverage guards before I/O including strandBase and foreign add-dots', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = feed.append('alice', [new NodeAdd('n1', new Dot('alice', 1))]);
    const b1 = feed.append('bob', [new NodeAdd('n2', new Dot('bob', 1))]);
    const service = new FrontierDerivationService({ lane: LANE, store, feed });

    const h0 = await service.verifyWitnessedFrontier({ frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]) });
    if (!(h0 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }

    // @ts-expect-error runtime guard for non-WitnessedFrontierDerivation predecessor
    await expect(service.extendCoverage({ predecessor: {}, frontier: new Map() }))
      .rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });

    // Cross-lane predecessor fails closed.
    const otherLaneService = new FrontierDerivationService({ lane: 'other', store, feed });
    await expect(otherLaneService.extendCoverage({ predecessor: h0, frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]) }))
      .rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });

    // Legacy / unsupported admission law predecessor fails closed.
    const legacyRecord = new VerifiedDerivationRecord({
      lane: LANE,
      derivationId: null,
      derivationRef: null,
      stored: h0.derivation.stored,
      admissionLaw: 'legacy-unverified/0',
      derivationLaw: h0.derivation.derivationLaw,
      predecessorRevision: null,
      patchesValidated: 2,
    });
    const legacyWitnessed = new WitnessedFrontierDerivation({
      derivation: legacyRecord,
      causalClosure: h0.causalClosure,
      dotMembership: h0.dotMembership,
    });
    await expect(service.extendCoverage({ predecessor: legacyWitnessed, frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]) }))
      .rejects.toMatchObject({ code: 'E_UNSUPPORTED_ADMISSION_LAW' });

    // Unwitnessed causalClosure or dotMembership fails closed.
    const noCausal = new WitnessedFrontierDerivation({
      derivation: h0.derivation,
      causalClosure: CausalClosureWitness.unwitnessed(),
      dotMembership: h0.dotMembership,
    });
    await expect(service.extendCoverage({ predecessor: noCausal, frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]) }))
      .rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_UNWITNESSED });

    const noDots = new WitnessedFrontierDerivation({
      derivation: h0.derivation,
      causalClosure: h0.causalClosure,
      dotMembership: ExactDotMembershipWitness.unwitnessed(),
    });
    await expect(service.extendCoverage({ predecessor: noDots, frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]) }))
      .rejects.toMatchObject({ code: E_DERIVATION_DOT_UNWITNESSED });

    // Removed writer requires explicit rebuild (DerivedBasisRebuildRequiredError).
    await expect(service.extendCoverage({ predecessor: h0, frontier: new Map([['alice', a1.sha]]) }))
      .rejects.toBeInstanceOf(DerivedBasisRebuildRequiredError);

    // Anchored predecessor reports derivationRef in DerivedBasisRebuildRequiredError context.
    const anchoredService = new FrontierDerivationService({
      lane: LANE,
      store,
      feed,
      anchorDerivation: async (id) => buildConeDerivationRef(LANE, id),
    });
    const anchoredH0 = await anchoredService.verifyWitnessedFrontier({
      frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]),
      derivationId: 'pinned-h0',
    });
    if (!(anchoredH0 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    await expect(anchoredService.extendCoverage({ predecessor: anchoredH0, frontier: new Map([['alice', a1.sha]]) }))
      .rejects.toMatchObject({
        code: DerivedBasisRebuildRequiredError.CODE,
        context: { basis: buildConeDerivationRef(LANE, 'pinned-h0') },
      });

    // Strand writer delta requires explicit strandBase; valid strandBase succeeds.
    const strandWriter = `@w.alice@s.${'a'.repeat(64)}`;
    const strandEntry = new PatchEntry({
      sha: '5'.repeat(40),
      patch: new Patch({ writer: strandWriter, lamport: 5, context: {}, ops: [new NodePropSet('n1', 'k', 'strand')] }),
    });
    feed.chains.set(strandWriter, [strandEntry]);
    const strandFrontier = new Map([['alice', a1.sha], ['bob', b1.sha], [strandWriter, strandEntry.sha]]);
    await expect(service.extendCoverage({ predecessor: h0, frontier: strandFrontier }))
      .rejects.toMatchObject({ code: 'E_STRAND_BASE_REQUIRED' });
    const strandBase = ConeFrontier.empty().advanced('alice', new ConeWriterPosition(a1.sha, 1));
    const extendedStrand = await service.extendCoverage({ predecessor: h0, frontier: strandFrontier, strandBase });
    expect(extendedStrand).toBeInstanceOf(WitnessedFrontierDerivation);

    // Foreign add-dot in delta suffix fails closed without mutating predecessor or storing basis.
    const eveSha = 'e'.repeat(40);
    feed.chains.set('eve', [
      new PatchEntry({
        sha: eveSha,
        patch: new Patch({ writer: 'eve', lamport: 3, context: {}, ops: [new NodeAdd('bad', new Dot('alice', 99))] }),
      }),
    ]);
    const storeBasisSpy = vi.spyOn(store, 'storeBasis');
    await expect(service.extendCoverage({
      predecessor: h0,
      frontier: new Map([['alice', a1.sha], ['bob', b1.sha], ['eve', eveSha]]),
    })).rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
    expect(storeBasisSpy).not.toHaveBeenCalled();
  });

  it('enforces resurrection-read thresholds below, at, and above completion plus cumulative tracker exhaustion before storeBasis', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const { f20, f21 } = seedTwentyOneWriters(feed);
    const anchor = vi.fn(async (id: string) => buildConeDerivationRef(LANE, id));
    const service = new FrontierDerivationService({ lane: LANE, store, feed, anchorDerivation: anchor });

    const h20 = await service.verifyWitnessedFrontier({ frontier: f20, derivationId: 'h20' });
    if (!(h20 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    anchor.mockClear();
    const storeBasisSpy = vi.spyOn(store, 'storeBasis');

    // Threshold 3 (below 4 required resurrection reads): aborts before storeBasis or anchor.
    await expect(service.extendCoverage({
      predecessor: h20,
      frontier: f21,
      derivationId: 'h21-fail',
      budget: { maxResurrectionReads: 3 },
    })).rejects.toMatchObject({
      code: E_RECOVERY_BUDGET_EXHAUSTED,
      usage: { patchDecodes: 1, resurrectionReads: 4, totalPatchReads: 5 },
    });
    expect(storeBasisSpy).not.toHaveBeenCalled();
    expect(anchor).not.toHaveBeenCalled();

    // Threshold 4 (exact) and 5 (above) both complete with identical records.
    const at4 = await service.extendCoverage({
      predecessor: h20,
      frontier: f21,
      budget: { maxResurrectionReads: 4 },
    });
    const at5 = await service.extendCoverage({
      predecessor: h20,
      frontier: f21,
      budget: { maxResurrectionReads: 5 },
    });
    expect(at4).toBeInstanceOf(WitnessedFrontierDerivation);
    expect(at5).toBeInstanceOf(WitnessedFrontierDerivation);
    if (!(at4 instanceof WitnessedFrontierDerivation) || !(at5 instanceof WitnessedFrontierDerivation)) {
      throw new Error('expected WitnessedFrontierDerivation');
    }
    expect(normalizedRecords(store, at4)).toEqual(normalizedRecords(store, at5));

    // Cumulative multi-step tracker across verifyWitnessedFrontier (20 decodes) + extendCoverage (1 decode + 4 resurrections = 25 total).
    storeBasisSpy.mockClear();
    const tightTracker = new RecoveryBudgetTracker();
    const step1 = await service.verifyWitnessedFrontier({
      frontier: f20,
      budget: { maxTotalPatchReads: 24, tracker: tightTracker },
    });
    if (!(step1 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    expect(tightTracker.snapshot()).toEqual({ patchDecodes: 20, resurrectionReads: 0, totalPatchReads: 20 });
    storeBasisSpy.mockClear();
    await expect(service.extendCoverage({
      predecessor: step1,
      frontier: f21,
      derivationId: 'h21-cumulative-fail',
      budget: { maxTotalPatchReads: 24, tracker: tightTracker },
    })).rejects.toMatchObject({
      code: E_RECOVERY_BUDGET_EXHAUSTED,
      usage: { patchDecodes: 21, resurrectionReads: 4, totalPatchReads: 25 },
    });
    expect(storeBasisSpy).not.toHaveBeenCalled();
    expect(anchor).not.toHaveBeenCalled();

    const okTracker = new RecoveryBudgetTracker();
    const ok1 = await service.verifyWitnessedFrontier({
      frontier: f20,
      budget: { maxTotalPatchReads: 25, tracker: okTracker },
    });
    if (!(ok1 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    const ok2 = await service.extendCoverage({
      predecessor: ok1,
      frontier: f21,
      budget: { maxTotalPatchReads: 25, tracker: okTracker },
    });
    expect(ok2).toBeInstanceOf(WitnessedFrontierDerivation);
    expect(okTracker.snapshot()).toEqual({ patchDecodes: 21, resurrectionReads: 4, totalPatchReads: 25 });
  });

  it('returns typed obstructions for unavailable/tampered historical patches and unavailable ConeDotPage records while keeping predecessor intact', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const { writes20, f20, f21 } = seedTwentyOneWriters(feed);
    const anchor = vi.fn(async (id: string) => buildConeDerivationRef(LANE, id));
    const service = new FrontierDerivationService({ lane: LANE, store, feed, anchorDerivation: anchor });

    const h20 = await service.verifyWitnessedFrontier({ frontier: f20, derivationId: 'h20' });
    if (!(h20 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    anchor.mockClear();
    const storeBasisSpy = vi.spyOn(store, 'storeBasis');

    // Missing historical resurrection patch (w03 absent) -> HistoricalPatchUnavailableObstruction (E_HISTORICAL_PATCH_UNAVAILABLE).
    const savedW03 = feed.chains.get('w03') ?? [];
    feed.chains.delete('w03');
    const missingPatch = await service.extendCoverage({ predecessor: h20, frontier: f21, derivationId: 'h21-missing' });
    expect(missingPatch).toBeInstanceOf(HistoricalPatchUnavailableObstruction);
    if (!(missingPatch instanceof HistoricalPatchUnavailableObstruction)) { throw new Error('expected HistoricalPatchUnavailableObstruction'); }
    expect(missingPatch.code).toBe(E_HISTORICAL_PATCH_UNAVAILABLE);
    expect(missingPatch.recovery).toBeInstanceOf(ConeRecoveryObstruction);
    expect(missingPatch.reason).toBe('unavailable');
    expect(missingPatch.event.writerId).toBe('w03');
    expect(missingPatch.describe()).toContain('restore its authoritative patch source');
    expect(storeBasisSpy).not.toHaveBeenCalled();
    expect(anchor).not.toHaveBeenCalled();

    // Predecessor H_20 remains completely readable and intact.
    const nodeAtH20 = await new ConeReader(store).node(h20.derivation.root, 'task:hot');
    const plurality = ConePluralityReader.register(nodeAtH20, 'status');
    expect(plurality?.winner).toMatchObject({ writer: 'w19', value: 'val-19' });
    expect(plurality?.siblings).toHaveLength(15);
    expect(plurality?.overflow).toBe(4);

    // Tampered historical resurrection patch -> ConeRecoveryObstruction with reason 'inconsistent'.
    const w03Original = writes20[3];
    if (w03Original === undefined) { throw new Error('expected w03'); }
    feed.chains.set('w03', [
      new PatchEntry({
        sha: w03Original.sha,
        patch: new Patch({ writer: 'w03', lamport: 2, context: {}, ops: [new NodePropSet('task:hot', 'other', 'tampered')] }),
      }),
    ]);
    const tampered = await service.extendCoverage({ predecessor: h20, frontier: f21, derivationId: 'h21-tampered' });
    expect(tampered).toBeInstanceOf(ConeRecoveryObstruction);
    if (!(tampered instanceof ConeRecoveryObstruction)) { throw new Error('expected ConeRecoveryObstruction'); }
    expect(tampered.reason).toBe('inconsistent');
    expect(tampered.event.writerId).toBe('w03');
    expect(storeBasisSpy).not.toHaveBeenCalled();
    expect(anchor).not.toHaveBeenCalled();
    feed.chains.set('w03', savedW03);

    // Runtime guards on HistoricalPatchUnavailableObstruction & ConeDotPageUnavailableObstruction.
    // @ts-expect-error runtime guard for non-ConeRecoveryObstruction
    expect(() => new HistoricalPatchUnavailableObstruction({})).toThrow(ConeRecordError);
    // @ts-expect-error runtime guard for non-ConeRoot
    expect(() => new ConeDotPageUnavailableObstruction({ root: {}, detail: 'missing' })).toThrow(ConeRecordError);
    expect(() => new ConeDotPageUnavailableObstruction({ root: ConeBasis.empty().root, detail: '' })).toThrow(ConeRecordError);
    expect(new ConeDotPageUnavailableObstruction({ root: ConeBasis.empty().root, detail: 'gone' }).describe()).toContain('(empty)');
    expect(new ConeDotPageUnavailableObstruction({ root: h20.derivation.root, detail: 'gone' }).describe()).toContain(h20.derivation.root.revision());

    const dummyEvent = new EventId(1, 'w03', w03Original.sha, 0);
    const sourceReq = new HistoricalPatchUnavailableObstruction(new ConeRecoveryObstruction(dummyEvent, 'source-required'));
    expect(sourceReq.reason).toBe('source-required');
  });

  it('fails closed on missing ConeDotPage records during fold or witness evaluation and propagates ConeStoreUnavailableError', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = new PatchEntry({
      sha: '1'.repeat(40),
      patch: new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }),
    });
    const b1 = new PatchEntry({
      sha: '2'.repeat(40),
      patch: new Patch({
        writer: 'bob',
        lamport: 2,
        context: { alice: 1 },
        ops: [new NodeRemove('n1', ['alice:1'])],
        observedFrontier: new ObservedWriteFrontier(LANE, [new ObservedWriterHead('alice', a1.sha, 1)]),
      }),
    });
    const bPropOnly = new PatchEntry({
      sha: '3'.repeat(40),
      patch: new Patch({
        writer: 'bob',
        lamport: 2,
        context: { alice: 1 },
        ops: [new NodePropSet('n1', 'k', 'v')],
      }),
    });
    feed.chains.set('alice', [a1]);
    const anchor = vi.fn(async (id: string) => buildConeDerivationRef(LANE, id));
    const service = new FrontierDerivationService({ lane: LANE, store, feed, anchorDerivation: anchor });

    const h0 = await service.verifyWitnessedFrontier({ frontier: new Map([['alice', a1.sha]]) });
    if (!(h0 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }
    const storeBasisSpy = vi.spyOn(store, 'storeBasis');

    // 1. Direct ExactDotMembershipWitness: missing ConeDotPage -> ConeRecordError(E_CONE_DOT_PAGE_UNAVAILABLE); transient -> ConeStoreUnavailableError.
    const readSpy = vi.spyOn(store, 'readRecords');
    readSpy.mockRejectedValueOnce(new PersistenceError('missing dot blob', PersistenceError.E_MISSING_OBJECT));
    await expect(ExactDotMembershipWitness.fromGenesis([b1], store, h0.derivation.root))
      .rejects.toMatchObject({ code: E_CONE_DOT_PAGE_UNAVAILABLE });

    const transient = new ConeStoreUnavailableError('read a blob', new PersistenceError('io', PersistenceError.E_REF_IO));
    readSpy.mockRejectedValueOnce(transient);
    await expect(ExactDotMembershipWitness.fromGenesis([b1], store, h0.derivation.root))
      .rejects.toBe(transient);

    // 2. Missing ConeDotPage during ExactDotMembershipWitness.extended in extendCoverage -> ConeDotPageUnavailableObstruction before storeBasis/anchor.
    feed.chains.set('bob', [b1]);
    readSpy.mockImplementation(async (root, keys) => {
      if (!root.equals(h0.derivation.root)) {
        throw new PersistenceError('missing dot page in witness', PersistenceError.E_MISSING_OBJECT);
      }
      return await InMemoryConeRecordStore.prototype.readRecords.call(store, root, keys);
    });
    const witnessMissing = await service.extendCoverage({
      predecessor: h0,
      frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]),
      derivationId: 'should-not-anchor',
    });
    expect(witnessMissing).toBeInstanceOf(ConeDotPageUnavailableObstruction);
    if (witnessMissing instanceof ConeDotPageUnavailableObstruction) {
      expect(witnessMissing.code).toBe(E_CONE_DOT_PAGE_UNAVAILABLE);
    }
    expect(storeBasisSpy).not.toHaveBeenCalled();
    expect(anchor).not.toHaveBeenCalled();

    // 3. Transient ConeStoreUnavailableError during ExactDotMembershipWitness.extended propagates without calling storeBasis/anchor.
    readSpy.mockImplementation(async (root, keys) => {
      if (!root.equals(h0.derivation.root)) {
        throw transient;
      }
      return await InMemoryConeRecordStore.prototype.readRecords.call(store, root, keys);
    });
    await expect(service.extendCoverage({
      predecessor: h0,
      frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]),
      derivationId: 'should-not-anchor',
    })).rejects.toBe(transient);
    expect(storeBasisSpy).not.toHaveBeenCalled();
    expect(anchor).not.toHaveBeenCalled();
    readSpy.mockReset();
    readSpy.mockImplementation(async (root, keys) => await InMemoryConeRecordStore.prototype.readRecords.call(store, root, keys));

    // 4. Missing ConeDotPage during ConeFold.fold (detected by dot-page probe) -> ConeDotPageUnavailableObstruction.
    readSpy.mockRejectedValueOnce(new PersistenceError('missing dot page in fold', PersistenceError.E_MISSING_OBJECT));
    readSpy.mockRejectedValueOnce(new PersistenceError('missing dot page probe', PersistenceError.E_MISSING_OBJECT));
    const foldMissingDot = await service.extendCoverage({
      predecessor: h0,
      frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]),
    });
    expect(foldMissingDot).toBeInstanceOf(ConeDotPageUnavailableObstruction);
    expect(storeBasisSpy).not.toHaveBeenCalled();

    // 5. Missing non-dot object during ConeFold.fold (dot-page probe succeeds) rethrows original PersistenceError.
    readSpy.mockRejectedValueOnce(new PersistenceError('missing node blob', PersistenceError.E_MISSING_OBJECT));
    readSpy.mockImplementationOnce(async (root, keys) => await InMemoryConeRecordStore.prototype.readRecords.call(store, root, keys));
    await expect(service.extendCoverage({
      predecessor: h0,
      frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]),
    })).rejects.toMatchObject({ code: PersistenceError.E_MISSING_OBJECT, message: 'missing node blob' });

    // 6. Probe encountering transient ConeStoreUnavailableError propagates cleanly.
    readSpy.mockRejectedValueOnce(new PersistenceError('missing blob', PersistenceError.E_MISSING_OBJECT));
    readSpy.mockRejectedValueOnce(transient);
    await expect(service.extendCoverage({
      predecessor: h0,
      frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]),
    })).rejects.toBe(transient);

    // 7. Non-E_MISSING_OBJECT PersistenceError during fold and E_MISSING_OBJECT on property-only patch (zero dot keys) rethrow.
    readSpy.mockRejectedValueOnce(new PersistenceError('ref io', PersistenceError.E_REF_IO));
    await expect(service.extendCoverage({
      predecessor: h0,
      frontier: new Map([['alice', a1.sha], ['bob', b1.sha]]),
    })).rejects.toMatchObject({ code: PersistenceError.E_REF_IO });

    feed.chains.set('bob', [bPropOnly]);
    readSpy.mockRejectedValueOnce(new PersistenceError('missing prop node', PersistenceError.E_MISSING_OBJECT));
    await expect(service.extendCoverage({
      predecessor: h0,
      frontier: new Map([['alice', a1.sha], ['bob', bPropOnly.sha]]),
    })).rejects.toMatchObject({ code: PersistenceError.E_MISSING_OBJECT });

    readSpy.mockRestore();
  });
});
