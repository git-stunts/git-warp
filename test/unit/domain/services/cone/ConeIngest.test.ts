import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import OwnedReferenceActivation from '../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import CapturedConeBasis from '../../../../../src/domain/services/cone/CapturedConeBasis.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeFrontier from '../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeWriterPosition from '../../../../../src/domain/services/cone/ConeWriterPosition.ts';
import ConeCapturedBasisObstruction from '../../../../../src/domain/services/cone/ConeCapturedBasisObstruction.ts';
import ConeContendedObstruction from '../../../../../src/domain/services/cone/ConeContendedObstruction.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from '../../../../../src/domain/services/cone/recovery/ConeDotPageUnavailableObstruction.ts';
import ExactDotMembershipWitness from '../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import ConeIngest from '../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeIngestAdvanced from '../../../../../src/domain/services/cone/ConeIngestAdvanced.ts';
import ConeIngestCurrent from '../../../../../src/domain/services/cone/ConeIngestCurrent.ts';
import ConeIngestObstructed from '../../../../../src/domain/services/cone/ConeIngestObstructed.ts';
import ConeOwnedReferenceMark from '../../../../../src/domain/services/cone/ConeOwnedReferenceMark.ts';
import ConeOwnedReferenceObstruction from '../../../../../src/domain/services/cone/ConeOwnedReferenceObstruction.ts';
import ConeReader from '../../../../../src/domain/services/cone/ConeReader.ts';
import ConeSharedDotObstruction from '../../../../../src/domain/services/cone/ConeSharedDotObstruction.ts';
import ConeWriterDivergedObstruction from '../../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeWriterPatches from '../../../../../src/domain/services/cone/ConeWriterPatches.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import Patch from '../../../../../src/domain/types/Patch.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import ConeBasisScope from '../../../../../src/domain/services/cone/ConeBasisScope.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import LaneConeScope from '../../../../../src/domain/services/cone/LaneConeScope.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import { captureMemoryConeBasis } from '../../../../helpers/captureMemoryConeBasis.ts';

const LANE = 'events';
const HEAD_OF_LANE = ConeBasisHead.forLane(LANE);

class MemoryFeed extends MemoryConeFeed {
  constructor() {
    super(LANE);
  }
}

function fixture(): { store: InMemoryConeRecordStore; feed: MemoryFeed; ingest: ConeIngest } {
  const store = new InMemoryConeRecordStore();
  const feed = new MemoryFeed();
  return { store, feed, ingest: new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) }) };
}

describe('ConeIngest.advance', () => {
  it('folds every writer from the empty basis, then reports current', async () => {
    const { store, feed, ingest } = fixture();
    feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    feed.append('w2', [new NodeAdd('b', new Dot('w2', 1)), new NodePropSet('b', 'k', 'v')]);
    const advanced = await ingest.advance();
    expect(advanced).toBeInstanceOf(ConeIngestAdvanced);
    expect(advanced instanceof ConeIngestAdvanced ? advanced.foldedPatches : 0).toBe(2);
    const stored = await store.readBasis(HEAD_OF_LANE);
    expect(stored?.basis.frontier.position('w2')?.lamport).toBe(1);
    const reader = new ConeReader(store);
    expect((await reader.node(stored?.basis.root ?? ConeBasis.empty().root, 'b')).isAlive()).toBe(true);
    const again = await ingest.advance();
    expect(again).toBeInstanceOf(ConeIngestCurrent);
    expect(again instanceof ConeIngestCurrent ? again.stored : null).toBe(stored);
  });

  it('reports current for a clone with no writers and no basis', async () => {
    const { ingest } = fixture();
    const outcome = await ingest.advance();
    expect(outcome).toBeInstanceOf(ConeIngestCurrent);
    expect(outcome instanceof ConeIngestCurrent ? outcome.stored : 'x').toBeNull();
  });

  it('reads only the range after the folded frontier', async () => {
    const { feed, ingest } = fixture();
    const first = feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    await ingest.advance();
    feed.append('w1', [new NodeRemove('a', ['w1:1'])]);
    feed.ranges.length = 0;
    const outcome = await ingest.advance();
    expect(outcome instanceof ConeIngestAdvanced ? outcome.foldedPatches : 0).toBe(1);
    expect(feed.ranges).toEqual([{ writerId: 'w1', fromSha: first.sha, toSha: feed.chains.get('w1')?.[1]?.sha }]);
  });

  it('publishes nothing when a writer diverged or a patch shares a dot', async () => {
    const diverged = fixture();
    diverged.feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    diverged.feed.diverged.add('w1');
    const blocked = await diverged.ingest.advance();
    expect(blocked instanceof ConeIngestObstructed ? blocked.obstruction : null).toBeInstanceOf(ConeWriterDivergedObstruction);
    expect(await diverged.store.readBasis(HEAD_OF_LANE)).toBeNull();

    const shared = fixture();
    shared.feed.append('w1', [new NodeAdd('a', new Dot('w1', 1)), new NodeAdd('b', new Dot('w1', 1))]);
    shared.feed.append('w1', [new NodeRemove('a', ['w1:1'])]);
    const refused = await shared.ingest.advance();
    expect(refused instanceof ConeIngestObstructed ? refused.obstruction : null).toBeInstanceOf(ConeSharedDotObstruction);
    expect(await shared.store.readBasis(HEAD_OF_LANE)).toBeNull();
  });

  it('retries after losing the head race and reports contention when it never wins', async () => {
    const { store, feed, ingest } = fixture();
    feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    let races = 1;
    store.beforePublish = async (head) => {
      if (races > 0) {
        races -= 1;
        store.forceHead(head);
      }
    };
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);
    expect(feed.ranges.length).toBe(2);

    const contended = fixture();
    contended.feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    contended.store.beforePublish = async (head) => { contended.store.forceHead(head); };
    const ingest2 = new ConeIngest({ store: contended.store, feed: contended.feed, scope: new LaneConeScope(LANE), attempts: 2 });
    const outcome = await ingest2.advance();
    expect(outcome instanceof ConeIngestObstructed ? outcome.obstruction : null).toBeInstanceOf(ConeContendedObstruction);
  });

  it('needs at least one attempt', () => {
    const { store, feed } = fixture();
    expect(() => new ConeIngest({ store, feed, scope: new LaneConeScope(LANE), attempts: 0 })).toThrow('at least one attempt');
  });

  it('re-seeds and publishes over a stored basis when a previously folded writer leaves the scope tips', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryFeed();
    const w1 = feed.append('w1', [new NodeAdd('kept', new Dot('w1', 1))]);
    const w2 = feed.append('w2', [new NodeAdd('removed', new Dot('w2', 1))]);
    let currentTips = new Map([['w1', w1.sha], ['w2', w2.sha]]);
    const scope = new (class extends ConeBasisScope {
      readonly head = HEAD_OF_LANE;
      override tips(): Promise<ReadonlyMap<string, string>> { return Promise.resolve(new Map(currentTips)); }
      override seed(): Promise<ConeBasis> { return Promise.resolve(ConeBasis.empty()); }
    })();
    const ingest = new ConeIngest({ store, feed, scope });
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);

    currentTips = new Map([['w1', w1.sha]]);
    const rebuilt = await ingest.advance();
    expect(rebuilt).toBeInstanceOf(ConeIngestAdvanced);
    const storedAfterDrop = await store.readBasis(HEAD_OF_LANE);
    expect(storedAfterDrop?.basis.frontier.position('w2')).toBeNull();
    const reader = new ConeReader(store);
    expect((await reader.node(storedAfterDrop?.basis.root ?? ConeBasis.empty().root, 'kept')).isAlive()).toBe(true);
    expect((await reader.node(storedAfterDrop?.basis.root ?? ConeBasis.empty().root, 'removed')).isAlive()).toBe(false);

    currentTips = new Map();
    const cleared = await ingest.advance();
    expect(cleared).toBeInstanceOf(ConeIngestAdvanced);
    const storedEmpty = await store.readBasis(HEAD_OF_LANE);
    expect(storedEmpty?.basis.frontier.writerCount).toBe(0);
    expect((await reader.node(storedEmpty?.basis.root ?? ConeBasis.empty().root, 'kept')).isAlive()).toBe(false);
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestCurrent);
  });

  it('returns the seed obstruction when re-seeding after a writer leaves the scope tips', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryFeed();
    const w1 = feed.append('w1', [new NodeAdd('kept', new Dot('w1', 1))]);
    let currentTips = new Map([['w1', w1.sha]]);
    let seedObstruction: ConeContendedObstruction | null = null;
    const scope = new (class extends ConeBasisScope {
      readonly head = HEAD_OF_LANE;
      override tips(): Promise<ReadonlyMap<string, string>> { return Promise.resolve(new Map(currentTips)); }
      override seed(): Promise<ConeBasis | ConeContendedObstruction> { return Promise.resolve(seedObstruction ?? ConeBasis.empty()); }
    })();
    const ingest = new ConeIngest({ store, feed, scope });
    expect(await ingest.advance()).toBeInstanceOf(ConeIngestAdvanced);

    currentTips = new Map();
    seedObstruction = new ConeContendedObstruction(LANE, 1);
    const blocked = await ingest.advance();
    expect(blocked instanceof ConeIngestObstructed ? blocked.obstruction : null).toBe(seedObstruction);
  });
});

describe('ConeIngest.advanceCaptured', () => {
  it('refuses a marked captured revision before replay while admission is closed', async () => {
    const { store, feed, ingest } = fixture();
    const empty = ConeBasis.empty();
    const marked = store.forceHead(HEAD_OF_LANE, new ConeBasis(empty.root, empty.frontier, ConeOwnedReferenceMark.HELD));
    const capture = await captureMemoryConeBasis(LANE, store, feed);

    expect(await ingest.advanceCaptured(capture)).toBeInstanceOf(ConeOwnedReferenceObstruction);
    expect(feed.ranges).toEqual([]);
    expect(await store.readBasis(HEAD_OF_LANE)).toBe(marked);
  });

  it('keeps the captured seed mark when an open fold publishes an advanced basis', async () => {
    const { store, feed } = fixture();
    const empty = ConeBasis.empty();
    store.forceHead(HEAD_OF_LANE, new ConeBasis(empty.root, empty.frontier, ConeOwnedReferenceMark.HELD));
    feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    const capture = await captureMemoryConeBasis(LANE, store, feed);
    const admission = ReferenceAdmissionPolicy.of(OwnedReferenceActivation.forState({ open: true }));
    const ingest = new ConeIngest({ store, feed, scope: new LaneConeScope(LANE), admission });

    const outcome = await ingest.advanceCaptured(capture);

    expect(outcome instanceof ConeBasis ? outcome.ownedReferences : null).toBe(ConeOwnedReferenceMark.HELD);
    expect((await store.readBasis(HEAD_OF_LANE))?.basis).toBe(outcome);
  });

  it('keeps the published basis when a captured writer range is unavailable', async () => {
    const { store, feed, ingest } = fixture();
    feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    await ingest.advance();
    const published = await store.readBasis(HEAD_OF_LANE);
    feed.append('w1', [new NodePropSet('a', 'k', 'captured')]);
    const capture = await captureMemoryConeBasis(LANE, store, feed);
    feed.diverged.add('w1');

    expect(await ingest.advanceCaptured(capture)).toBeInstanceOf(ConeWriterDivergedObstruction);
    expect(await store.readBasis(HEAD_OF_LANE)).toBe(published);
  });

  it('refuses a fold that fails to reach every captured tip', async () => {
    const { store, feed, ingest } = fixture();
    feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    await ingest.advance();
    const published = await store.readBasis(HEAD_OF_LANE);
    const absentTip = 'f'.repeat(40);
    const capture = await CapturedConeBasis.of(new NodeCryptoAdapter(), LANE, {
      seedRevision: published?.revision ?? null,
      tips: new Map([['w1', absentTip]]),
    });

    const outcome = await ingest.advanceCaptured(capture);
    expect(outcome).toMatchObject({ code: 'E_CONE_CAPTURED_BASIS' });
    expect(outcome instanceof ConeCapturedBasisObstruction ? outcome.describe() : null)
      .toBe('The authorized basis could not be reconstructed');
    expect(await store.readBasis(HEAD_OF_LANE)).toBe(published);
  });

  it('rebuilds from empty and publishes over a stale seed when a writer is absent from the captured tips', async () => {
    const { store, feed, ingest } = fixture();
    const w1 = feed.append('w1', [new NodeAdd('kept', new Dot('w1', 1))]);
    feed.append('w2', [new NodeAdd('removed', new Dot('w2', 1))]);
    await ingest.advance();
    const stale = await store.readBasis(HEAD_OF_LANE);
    const reduced = await CapturedConeBasis.of(new NodeCryptoAdapter(), LANE, {
      seedRevision: stale?.revision ?? null,
      tips: new Map([['w1', w1.sha]]),
    });
    const outcome = await ingest.advanceCaptured(reduced);
    expect(outcome).toBeInstanceOf(ConeBasis);
    const reader = new ConeReader(store);
    const keptBasis = outcome instanceof ConeBasis ? outcome : ConeBasis.empty();
    expect(keptBasis.frontier.position('w2')).toBeNull();
    expect((await reader.node(keptBasis.root, 'kept')).isAlive()).toBe(true);
    expect((await reader.node(keptBasis.root, 'removed')).isAlive()).toBe(false);
    const afterReduced = await store.readBasis(HEAD_OF_LANE);
    expect(afterReduced?.basis.frontier.position('w2')).toBeNull();

    const emptyCapture = await CapturedConeBasis.of(new NodeCryptoAdapter(), LANE, {
      seedRevision: afterReduced?.revision ?? null,
      tips: new Map(),
    });
    const emptyOutcome = await ingest.advanceCaptured(emptyCapture);
    expect(emptyOutcome).toBeInstanceOf(ConeBasis);
    expect((await store.readBasis(HEAD_OF_LANE))?.basis.frontier.writerCount).toBe(0);
  });
});

describe('ConeIngest.foldCommitted', () => {
  it('folds the one new patch when the basis holds its parent', async () => {
    const { store, feed, ingest } = fixture();
    const first = feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    await ingest.advance();
    const second = feed.append('w1', [new NodePropSet('a', 'k', 1)]);
    feed.ranges.length = 0;
    const outcome = await ingest.foldCommitted(second, first.sha);
    expect(outcome instanceof ConeIngestAdvanced ? outcome.foldedPatches : 0).toBe(1);
    expect(feed.ranges).toEqual([]);
    expect((await store.readBasis(HEAD_OF_LANE))?.basis.frontier.position('w1')?.sha).toBe(second.sha);
    expect(await ingest.foldCommitted(second, first.sha)).toBeInstanceOf(ConeIngestCurrent);
  });

  it('falls back to a full advance when the parent is not folded or the race is lost', async () => {
    const { store, feed, ingest } = fixture();
    feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    const second = feed.append('w1', [new NodePropSet('a', 'k', 1)]);
    const unfolded = await ingest.foldCommitted(second, feed.chains.get('w1')?.[0]?.sha ?? null);
    expect(unfolded instanceof ConeIngestAdvanced ? unfolded.foldedPatches : 0).toBe(2);

    const third = feed.append('w1', [new NodePropSet('a', 'k', 2)]);
    let races = 1;
    store.beforePublish = async (head) => {
      if (races > 0) {
        races -= 1;
        const current = await store.readBasis(head);
        store.forceHead(head, current?.basis);
      }
    };
    const raced = await ingest.foldCommitted(third, second.sha);
    expect(raced instanceof ConeIngestAdvanced ? raced.foldedPatches : 0).toBe(1);
  });

  it('returns the obstruction of a refused patch', async () => {
    const { feed, ingest } = fixture();
    const first = feed.append('w1', [new NodeAdd('a', new Dot('w1', 1)), new NodeAdd('b', new Dot('w1', 1))]);
    await ingest.advance();
    const remove = feed.append('w1', [new NodeRemove('a', ['w1:1'])]);
    const outcome = await ingest.foldCommitted(remove, first.sha);
    expect(outcome instanceof ConeIngestObstructed ? outcome.obstruction : null).toBeInstanceOf(ConeSharedDotObstruction);
  });

  it('persists whole-basis witness metadata, admits floating tombstones, and propagates witness obstructions (#1501)', async () => {
    // Floating tombstone is admitted by ConeIngest and recorded in ConeBasisWitness.unresolvedDotClaims.
    const { store, feed, ingest } = fixture();
    const floating = feed.append('bob', [new NodeRemove('n1', ['alice:1'])]);
    const adv = await ingest.advance();
    expect(adv).toBeInstanceOf(ConeIngestAdvanced);
    const stored = await store.readBasis(HEAD_OF_LANE);
    expect(stored?.basis.witness?.unresolvedDotClaims).toHaveLength(1);
    expect(stored?.basis.witness?.unresolvedDotClaims[0]).toMatchObject({
      patchSha: floating.sha, writer: 'alice', counter: 1, intrinsicFinding: 'absent-in-cut',
    });

    // When witness extension encounters ConeDotPageUnavailableObstruction, advance, foldCommitted, and advanceCaptured propagate it without publishing.
    const next = feed.append('bob', [new NodeAdd('n2', new Dot('bob', 1))]);
    const spy = vi.spyOn(ExactDotMembershipWitness.prototype, 'extended').mockRejectedValue(
      new ConeRecordError('missing dot page', { code: E_CONE_DOT_PAGE_UNAVAILABLE }),
    );
    try {
      const advObs = await ingest.advance();
      expect(advObs instanceof ConeIngestObstructed ? advObs.obstruction : null).toBeInstanceOf(ConeDotPageUnavailableObstruction);
      const foldObs = await ingest.foldCommitted(next, floating.sha);
      expect(foldObs instanceof ConeIngestObstructed ? foldObs.obstruction : null).toBeInstanceOf(ConeDotPageUnavailableObstruction);
      const cap = await captureMemoryConeBasis(LANE, store, feed);
      const capObs = await ingest.advanceCaptured(cap);
      expect(capObs).toBeInstanceOf(ConeDotPageUnavailableObstruction);
      expect((await store.readBasis(HEAD_OF_LANE))?.revision).toBe(stored?.revision);
    } finally {
      spy.mockRestore();
    }

    // BM-F-5: ConeIngest fails closed with DerivedBasisRebuildRequiredError on a non-empty unwitnessed basis.
    const unwitnessedStore = new InMemoryConeRecordStore();
    const unwitnessedFeed = new MemoryFeed();
    const first = unwitnessedFeed.append('alice', [new NodeAdd('n1', new Dot('alice', 1))]);
    unwitnessedStore.forceHead(
      HEAD_OF_LANE,
      new ConeBasis(ConeBasis.empty().root, ConeFrontier.empty().advanced('alice', new ConeWriterPosition(first.sha, 1))),
    );
    unwitnessedFeed.append('alice', [new NodeAdd('n2', new Dot('alice', 2))]);
    const unwitnessedIngest = new ConeIngest({ store: unwitnessedStore, feed: unwitnessedFeed, scope: new LaneConeScope(LANE) });
    await expect(unwitnessedIngest.advance()).rejects.toBeInstanceOf(DerivedBasisRebuildRequiredError);
  });
});
