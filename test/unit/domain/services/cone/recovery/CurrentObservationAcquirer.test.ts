import { assert, describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import { E_RECOVERY_BUDGET_EXHAUSTED } from '../../../../../../src/domain/errors/RecoveryBudgetError.ts';
import ConeBasis from '../../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeContendedObstruction from '../../../../../../src/domain/services/cone/ConeContendedObstruction.ts';
import ConeIngest from '../../../../../../src/domain/services/cone/ConeIngest.ts';
import ConeLaneBasis from '../../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeObstruction from '../../../../../../src/domain/services/cone/ConeObstruction.ts';
import ConeOwnedReferenceObstruction from '../../../../../../src/domain/services/cone/ConeOwnedReferenceObstruction.ts';
import ConeSharedDotObstruction from '../../../../../../src/domain/services/cone/ConeSharedDotObstruction.ts';
import ConeTipSource, { type ConeTipSample } from '../../../../../../src/domain/services/cone/ConeTipSource.ts';
import ConeWriterDeletedObstruction, {
  E_WRITER_REF_DELETED,
} from '../../../../../../src/domain/services/cone/ConeWriterDeletedObstruction.ts';
import ConeWriterDivergedObstruction from '../../../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeWriterPatches from '../../../../../../src/domain/services/cone/ConeWriterPatches.ts';
import LaneConeScope from '../../../../../../src/domain/services/cone/LaneConeScope.ts';
import StrandBaseConeScope from '../../../../../../src/domain/services/cone/StrandBaseConeScope.ts';
import StrandConeScope from '../../../../../../src/domain/services/cone/StrandConeScope.ts';
import { E_DERIVATION_CAUSAL_GAP } from '../../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import CurrentObservationAcquirer from '../../../../../../src/domain/services/cone/recovery/CurrentObservationAcquirer.ts';
import {
  E_DERIVATION_DOT_MISSING_EVIDENCE,
  E_DERIVATION_DOT_REFUTED,
} from '../../../../../../src/domain/services/cone/recovery/DotMembershipAssessment.ts';
import ReferenceAdmissionPolicy from '../../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import AttachmentKey from '../../../../../../src/domain/graph/AttachmentKey.ts';
import NodeRecord from '../../../../../../src/domain/graph/NodeRecord.ts';
import GraphIdentity from '../../../../../../src/domain/graph/reference/GraphIdentity.ts';
import OwnedReferenceActivation from '../../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import ObservedWriteFrontier from '../../../../../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../../../../../src/domain/types/ObservedWriterHead.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';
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

function observed(entries: readonly PatchEntry[]): ObservedWriteFrontier {
  return new ObservedWriteFrontier(
    LANE,
    entries.map((entry) => new ObservedWriterHead(entry.patch.writer, entry.sha, entry.patch.lamport)),
  );
}

describe('CurrentObservationAcquirer', () => {
  it('certifies empty lanes without unnecessary store writes, retains on demand, and caches witnessed derivations', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const acquirer = new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) });

    const empty = await acquirer.acquire();
    expect(empty).not.toBeInstanceOf(ConeObstruction);
    if (empty instanceof ConeObstruction) { throw new Error('expected observation'); }
    expect(empty.basis.equals(ConeBasis.empty())).toBe(true);
    expect(empty.stored).toBeNull();

    const retainedEmpty = await acquirer.acquireRetained();
    expect(retainedEmpty).not.toBeInstanceOf(ConeObstruction);

    const a1 = pushPatch(feed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1)), new NodePropSet('n1', 'v', 1)],
    }));
    const first = await acquirer.acquire();
    if (first instanceof ConeObstruction) { throw new Error('expected observation'); }
    expect(first.witness).not.toBeNull();
    expect(first.basis.writerHeads()).toEqual(new Map([['alice', a1.sha]]));

    // Second acquire at the exact same frontier reuses the cached witness with zero patch reads.
    feed.ranges.length = 0;
    const second = await acquirer.acquire();
    if (second instanceof ConeObstruction) { throw new Error('expected observation'); }
    expect(feed.ranges).toEqual([]);
    expect(second.witness).toBe(first.witness);

    // Incremental advance extends cached witness reading only the new delta.
    const a2 = pushPatch(feed, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 1 },
      ops: [new NodePropSet('n1', 'v', 2)],
      observedFrontier: observed([a1]),
    }));
    const third = await acquirer.acquire();
    if (third instanceof ConeObstruction) { throw new Error('expected observation'); }
    expect(feed.ranges).toEqual([{ writerId: 'alice', fromSha: a1.sha, toSha: a2.sha }]);
    expect(third.basis.writerHeads()).toEqual(new Map([['alice', a2.sha]]));

    // Retained acquire returns the already-stored witnessed basis directly.
    const retained = await acquirer.acquireRetained();
    expect(retained).toBe(third.stored);
  });

  it('retries sample-stale concurrent writer registration incrementally within one cumulative guard and returns ConeContendedObstruction on exhaustion', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = pushPatch(feed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    let pass = 0;
    const daveTip = (): PatchEntry => pushPatch(feed, new Patch({
      writer: 'dave', lamport: 2, context: { alice: 1, dave: 1 },
      ops: [new NodeAdd('n2', new Dot('dave', 1))],
      observedFrontier: observed([a1]),
    }));
    let daveEntry: PatchEntry | null = null;
    vi.spyOn(feed, 'writerTips').mockImplementation(async () => {
      pass += 1;
      if (pass === 1) { return new Map([['alice', a1.sha]]); }
      if (pass === 2) { daveEntry = daveTip(); }
      return new Map([['alice', a1.sha], ['dave', daveEntry?.sha ?? a1.sha]]);
    });

    const acquirer = new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) });
    const acquired = await acquirer.acquire({ maxAttempts: 3, maxPatchDecodes: 2 });
    expect(acquired).not.toBeInstanceOf(ConeObstruction);
    if (acquired instanceof ConeObstruction) { throw new Error('expected observation'); }
    expect(acquired.basis.writerHeads().has('dave')).toBe(true);
    // Attempt 1 decoded alice; Attempt 2 extended with ONLY dave (never re-scanning alice).
    expect(feed.ranges.map((r) => r.writerId)).toEqual(['alice', 'dave']);

    // Persistent churn exhausts maxAttempts and returns ConeContendedObstruction.
    const churnFeed = new MemoryConeFeed(LANE);
    let seq = 0;
    vi.spyOn(churnFeed, 'writerTips').mockImplementation(async () => {
      seq += 1;
      const entry = pushPatch(churnFeed, new Patch({
        writer: 'alice', lamport: seq, context: { alice: seq },
        ops: [new NodeAdd(`k${seq}`, new Dot('alice', seq))],
      }));
      return new Map([['alice', entry.sha]]);
    });
    const contended = await new CurrentObservationAcquirer({
      store: new InMemoryConeRecordStore(),
      feed: churnFeed,
      scope: new LaneConeScope(LANE),
    }).acquire({ maxAttempts: 2 });
    expect(contended).toBeInstanceOf(ConeContendedObstruction);
    expect(await new CurrentObservationAcquirer({
      store: new InMemoryConeRecordStore(),
      feed: churnFeed,
      scope: new LaneConeScope(LANE),
    }).acquireRetained({ maxAttempts: 1 })).toBeInstanceOf(ConeContendedObstruction);
  });

  it('refuses writer deletion before T_1 and between T_1 and T_2 with ConeWriterDeletedObstruction', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = pushPatch(feed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    const b1 = pushPatch(feed, new Patch({
      writer: 'bob', lamport: 1, context: { bob: 1 },
      ops: [new NodeAdd('n2', new Dot('bob', 1))],
    }));
    const acquirer = new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) });
    expect(await acquirer.acquire()).not.toBeInstanceOf(ConeObstruction);

    // Delete bob before T_1 -> refused via cached witness/stored frontier.
    feed.chains.delete('bob');
    const deletedBefore = await acquirer.acquire();
    expect(deletedBefore).toBeInstanceOf(ConeWriterDeletedObstruction);
    if (deletedBefore instanceof ConeWriterDeletedObstruction) {
      expect(deletedBefore.code).toBe(E_WRITER_REF_DELETED);
      expect(deletedBefore.writerId).toBe('bob');
      expect(deletedBefore.describe()).toContain('bob');
    }

    // Delete alice between T_1 and T_2 on a fresh acquirer -> refused via two-pass check.
    const freshStore = new InMemoryConeRecordStore();
    const freshFeed = new MemoryConeFeed(LANE);
    const f1 = pushPatch(freshFeed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    let calls = 0;
    vi.spyOn(freshFeed, 'writerTips').mockImplementation(async () => {
      calls += 1;
      return calls === 1 ? new Map([['alice', f1.sha]]) : new Map();
    });
    const deletedBetween = await new CurrentObservationAcquirer({
      store: freshStore,
      feed: freshFeed,
      scope: new LaneConeScope(LANE),
    }).acquire();
    expect(deletedBetween).toBeInstanceOf(ConeWriterDeletedObstruction);
    if (deletedBetween instanceof ConeWriterDeletedObstruction) {
      expect(deletedBetween.writerId).toBe('alice');
    }
    expect(a1.sha).not.toBe(b1.sha);
  });

  it('handles torn causal gaps (retried then failing closed), missing dot evidence, and positively refuted dots', async () => {
    // 1. Torn causal gap resolved on retry when missing writer ref appears.
    const store1 = new InMemoryConeRecordStore();
    const feed1 = new MemoryConeFeed(LANE);
    const a1 = pushPatch(feed1, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    const b1 = pushPatch(feed1, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 },
      ops: [new NodeAdd('n2', new Dot('bob', 1))],
      observedFrontier: observed([a1]),
    }));
    let scan = 0;
    vi.spyOn(feed1, 'writerTips').mockImplementation(async () => {
      scan += 1;
      return scan <= 2 ? new Map([['bob', b1.sha]]) : new Map([['alice', a1.sha], ['bob', b1.sha]]);
    });
    const recovered = await new CurrentObservationAcquirer({ store: store1, feed: feed1, scope: new LaneConeScope(LANE) }).acquire();
    expect(recovered).not.toBeInstanceOf(ConeObstruction);

    // 2. Persistent torn causal gap exhausts retries and throws E_DERIVATION_CAUSAL_GAP.
    const store2 = new InMemoryConeRecordStore();
    const feed2 = new MemoryConeFeed(LANE);
    pushPatch(feed2, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 },
      ops: [new NodeAdd('n2', new Dot('bob', 1))],
    }));
    await expect(new CurrentObservationAcquirer({
      store: store2, feed: feed2, scope: new LaneConeScope(LANE),
    }).acquire({ maxAttempts: 2 })).rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });

    // 3. Positively refuted dot fails closed immediately on attempt 1 (E_DERIVATION_DOT_REFUTED).
    const store3 = new InMemoryConeRecordStore();
    const feed3 = new MemoryConeFeed(LANE);
    pushPatch(feed3, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 2 },
      ops: [new NodeAdd('n1', new Dot('alice', 2))],
    }));
    pushPatch(feed3, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 2 },
      ops: [new NodeRemove('n1', ['alice:1'])],
    }));
    await expect(new CurrentObservationAcquirer({
      store: store3, feed: feed3, scope: new LaneConeScope(LANE),
    }).acquire({ maxAttempts: 3 })).rejects.toMatchObject({ code: E_DERIVATION_DOT_REFUTED });

    // 4. Unminted dot from an absent writer with closed context fails closed after retries with E_DERIVATION_DOT_MISSING_EVIDENCE.
    const store4 = new InMemoryConeRecordStore();
    const feed4 = new MemoryConeFeed(LANE);
    pushPatch(feed4, new Patch({
      writer: 'bob', lamport: 1, context: {},
      ops: [new NodeRemove('n1', ['ghost:1'])],
    }));
    await expect(new CurrentObservationAcquirer({
      store: store4, feed: feed4, scope: new LaneConeScope(LANE),
    }).acquire({ maxAttempts: 2 })).rejects.toMatchObject({ code: E_DERIVATION_DOT_MISSING_EVIDENCE });
  });

  it('reuses epoch-verified on-disk stored basis with delta-only fold, handles delta retry/obstructions/owned-marks, and propagates rebuild required', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = pushPatch(feed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    // Seed an epoch-verified stored basis via ConeIngest (simulating prior run on disk).
    await new ConeIngest({ store, feed, scope: new LaneConeScope(LANE) }).advance();
    feed.ranges.length = 0;

    // Fresh acquirer (no in-memory witness) reuses stored basis with 0 patch reads.
    const acquirer = new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) });
    const reused = await acquirer.acquire();
    if (reused instanceof ConeObstruction) { throw new Error('expected observation'); }
    expect(feed.ranges).toEqual([]);
    expect(reused.stored).not.toBeNull();

    // Advance by delta with 2 writers behind (exercises sorted writer order) and same-size SHA advance between T_1 and T_2 (exercises sameTips value check).
    const a2 = pushPatch(feed, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 2 },
      ops: [new NodeAdd('n2', new Dot('alice', 2))],
    }));
    const c1 = pushPatch(feed, new Patch({
      writer: 'carol', lamport: 1, context: { carol: 1 },
      ops: [new NodeAdd('n2c', new Dot('carol', 1))],
    }));
    let a3Sha = '';
    let b1Sha = '';
    let tipCall = 0;
    const tipSpy = vi.spyOn(feed, 'writerTips').mockImplementation(async () => {
      tipCall += 1;
      if (tipCall === 1) { return new Map([['carol', c1.sha], ['alice', a2.sha]]); }
      if (tipCall === 2) {
        a3Sha = pushPatch(feed, new Patch({
          writer: 'alice', lamport: 3, context: { alice: 3 },
          ops: [new NodeAdd('n2b', new Dot('alice', 3))],
        })).sha;
        return new Map([['carol', c1.sha], ['alice', a3Sha]]);
      }
      if (tipCall === 3) { return new Map([['carol', c1.sha], ['alice', a3Sha]]); }
      if (tipCall === 4) {
        b1Sha = pushPatch(feed, new Patch({
          writer: 'bob', lamport: 1, context: { bob: 1 },
          ops: [new NodeAdd('n3', new Dot('bob', 1))],
        })).sha;
      }
      return new Map([['carol', c1.sha], ['alice', a3Sha], ['bob', b1Sha]]);
    });
    const deltaAcquired = await acquirer.acquire();
    tipSpy.mockRestore();
    if (deltaAcquired instanceof ConeObstruction) { throw new Error('expected observation'); }
    expect(feed.ranges).toEqual([
      { writerId: 'alice', fromSha: a1.sha, toSha: a2.sha },
      { writerId: 'carol', fromSha: null, toSha: c1.sha },
      { writerId: 'alice', fromSha: a2.sha, toSha: a3Sha },
      { writerId: 'bob', fromSha: null, toSha: b1Sha },
    ]);

    // Diverged writer on delta fold returns ConeWriterDivergedObstruction.
    pushPatch(feed, new Patch({
      writer: 'alice', lamport: 3, context: { alice: 3 },
      ops: [new NodeAdd('n4', new Dot('alice', 3))],
    }));
    feed.diverged.add('alice');
    expect(await acquirer.acquire()).toBeInstanceOf(ConeWriterDivergedObstruction);
    feed.diverged.delete('alice');

    // Duplicate add-dot on delta fold returns ConeSharedDotObstruction.
    const dupStore = new InMemoryConeRecordStore();
    const dupFeed = new MemoryConeFeed(LANE);
    pushPatch(dupFeed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    await new ConeIngest({ store: dupStore, feed: dupFeed, scope: new LaneConeScope(LANE) }).advance();
    pushPatch(dupFeed, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 1 },
      ops: [new NodeAdd('n2', new Dot('alice', 1))],
    }));
    pushPatch(dupFeed, new Patch({
      writer: 'alice', lamport: 3, context: { alice: 1 },
      ops: [new NodeRemove('n1', ['alice:1'])],
    }));
    expect(await new CurrentObservationAcquirer({ store: dupStore, feed: dupFeed, scope: new LaneConeScope(LANE) }).acquire())
      .toBeInstanceOf(ConeSharedDotObstruction);

    // Mismatched frontier returned by feed on delta fold throws E_CONE_REBUILD_FRONTIER.
    const badStore = new InMemoryConeRecordStore();
    const badFeed = new MemoryConeFeed(LANE);
    pushPatch(badFeed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    await new ConeIngest({ store: badStore, feed: badFeed, scope: new LaneConeScope(LANE) }).advance();
    const bad2 = pushPatch(badFeed, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 2 },
      ops: [new NodeAdd('n2', new Dot('alice', 2))],
    }));
    vi.spyOn(badFeed, 'patchesAfter').mockResolvedValueOnce(new ConeWriterPatches('alice', []));
    await expect(new CurrentObservationAcquirer({ store: badStore, feed: badFeed, scope: new LaneConeScope(LANE) }).acquire())
      .rejects.toMatchObject({ code: 'E_CONE_REBUILD_FRONTIER' });
    expect(bad2.sha).toBeDefined();

    // Owned-reference mark on stored basis fails closed when admission is closed, passes when open.
    const openAdmission = ReferenceAdmissionPolicy.of(OwnedReferenceActivation.forState({ open: true }));
    const ownedAttach = new ReferenceAttach({
      graph: new GraphIdentity(LANE),
      owner: NodeRecord.fromLegacyNodeId('n1'),
      slot: new AttachmentKey('child'),
      reference: owned('team/child'),
      observed: ['alice:1'],
      dots: [new Dot('alice', 2)],
    });
    const refStore = new InMemoryConeRecordStore();
    const refFeed = new MemoryConeFeed(LANE);
    pushPatch(refFeed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 2 },
      ops: [new NodeAdd('n1', new Dot('alice', 1)), ownedAttach],
    }));
    const openAcquirer = new CurrentObservationAcquirer({
      store: refStore, feed: refFeed, scope: new LaneConeScope(LANE), admission: openAdmission,
    });
    expect(await openAcquirer.acquire()).not.toBeInstanceOf(ConeObstruction);
    // Re-acquiring on the already-published marked basis under open admission passes the mark check.
    expect(await openAcquirer.acquire()).not.toBeInstanceOf(ConeObstruction);
    const closedAcquirer = new CurrentObservationAcquirer({
      store: refStore, feed: refFeed, scope: new LaneConeScope(LANE), admission: ReferenceAdmissionPolicy.CURRENT,
    });
    const refusedMarked = await closedAcquirer.acquire();
    assert(refusedMarked instanceof ConeOwnedReferenceObstruction, 'the closed acquirer refuses the marked basis');
    expect(refusedMarked.describe()).toContain(`cone basis ${ConeBasisHead.forLane(LANE).ref()} holds owned graph reference facts`);

    // Owned reference folded in delta path marks ownedReferences as HELD under open policy.
    const ref2Store = new InMemoryConeRecordStore();
    const ref2Feed = new MemoryConeFeed(LANE);
    pushPatch(ref2Feed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    await new ConeIngest({ store: ref2Store, feed: ref2Feed, scope: new LaneConeScope(LANE), admission: openAdmission }).advance();
    pushPatch(ref2Feed, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 2 },
      ops: [ownedAttach],
    }));
    const ref2Acquired = await new CurrentObservationAcquirer({
      store: ref2Store, feed: ref2Feed, scope: new LaneConeScope(LANE), admission: openAdmission,
    }).acquire();
    if (ref2Acquired instanceof ConeObstruction) { throw new Error('expected observation'); }
    expect(ref2Acquired.basis.ownedReferences.holdsOwnedFacts).toBe(true);

    // Pre-epoch stored basis propagates DerivedBasisRebuildRequiredError.
    const preEpochStore = new InMemoryConeRecordStore();
    vi.spyOn(preEpochStore, 'readBasis').mockRejectedValueOnce(new DerivedBasisRebuildRequiredError(ConeBasisHead.forLane(LANE).ref()));
    await expect(new CurrentObservationAcquirer({ store: preEpochStore, feed, scope: new LaneConeScope(LANE) }).acquire())
      .rejects.toThrow(DerivedBasisRebuildRequiredError);

    // Ref-scan ceiling throws RecoveryBudgetError.
    await expect(new CurrentObservationAcquirer({ store, feed, scope: new LaneConeScope(LANE) }).acquire({ maxRefEntriesScanned: 0 }))
      .rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });

    // Stored-basis writer deletion before T_1 on fresh acquirer (no cached witness) returns ConeWriterDeletedObstruction.
    const storedDelStore = new InMemoryConeRecordStore();
    const storedDelFeed = new MemoryConeFeed(LANE);
    pushPatch(storedDelFeed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    await new ConeIngest({ store: storedDelStore, feed: storedDelFeed, scope: new LaneConeScope(LANE) }).advance();
    storedDelFeed.chains.delete('alice');
    expect(await new CurrentObservationAcquirer({
      store: storedDelStore, feed: storedDelFeed, scope: new LaneConeScope(LANE),
    }).acquire()).toBeInstanceOf(ConeWriterDeletedObstruction);
  });

  it('supports StrandConeScope and StrandBaseConeScope including braid drop re-seeding, seed obstruction, and between-pass writer deletion', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const strandId = 'a'.repeat(64);
    const a1 = pushPatch(feed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    const b1 = pushPatch(feed, new Patch({
      writer: 'bob', lamport: 1, context: { bob: 1 },
      ops: [new NodeAdd('n2', new Dot('bob', 1))],
    }));

    const baseCone = ConeLaneBasis.ofStrandBase({
      store, feed, lane: LANE, strandId, baseFrontier: new Map([['alice', a1.sha]]),
    });
    const baseScope = new StrandBaseConeScope({ lane: LANE, strandId, frontier: new Map([['alice', a1.sha]]) });
    const baseAcquired = await new CurrentObservationAcquirer({ store, feed, scope: baseScope }).acquire();
    expect(baseAcquired).not.toBeInstanceOf(ConeObstruction);

    let currentTips = new Map([['alice', a1.sha], ['bob', b1.sha]]);
    const tipSource = new (class extends ConeTipSource {
      override async tips(): Promise<ReadonlyMap<string, string>> {
        return new Map(currentTips);
      }
    })();
    const strandScope = new StrandConeScope({ lane: LANE, strandId, tips: tipSource, base: baseCone });
    const strandAcquirer = new CurrentObservationAcquirer({ store, feed, scope: strandScope });

    const initial = await strandAcquirer.acquire();
    expect(initial).not.toBeInstanceOf(ConeObstruction);

    // Reuses stored strand basis when tips match.
    const unchanged = await strandAcquirer.acquire();
    expect(unchanged).not.toBeInstanceOf(ConeObstruction);

    // Dropping braid writer bob before T_1 re-seeds cleanly from strand base.
    currentTips = new Map([['alice', a1.sha]]);
    const reseeded = await strandAcquirer.acquire();
    expect(reseeded).not.toBeInstanceOf(ConeObstruction);
    if (!(reseeded instanceof ConeObstruction)) {
      expect(reseeded.basis.writerHeads()).toEqual(new Map([['alice', a1.sha]]));
    }

    // Thread #12: Strand between-pass writer deletion (bob present in T_1, absent in T_2) fails closed with E_WRITER_REF_DELETED.
    let delPass = 0;
    const delTipSource = new (class extends ConeTipSource {
      override async tips(): Promise<ReadonlyMap<string, string>> {
        delPass += 1;
        return delPass === 1 ? new Map([['alice', a1.sha], ['bob', b1.sha]]) : new Map([['alice', a1.sha]]);
      }
    })();
    const delStrand = new CurrentObservationAcquirer({
      store, feed, scope: new StrandConeScope({ lane: LANE, strandId, tips: delTipSource, base: baseCone }),
    });
    expect(await delStrand.acquire()).toMatchObject({ code: E_WRITER_REF_DELETED, writerId: 'bob' });

    // Seed obstruction propagates fail-closed.
    const failingBase = { advance: async () => new ConeWriterDivergedObstruction({ writerId: 'alice', foldedSha: null, tipSha: a1.sha }) };
    const failingScope = new StrandConeScope({ lane: LANE, strandId: 'b'.repeat(64), tips: tipSource, base: failingBase });
    expect(await new CurrentObservationAcquirer({ store, feed, scope: failingScope }).acquire())
      .toBeInstanceOf(ConeWriterDivergedObstruction);

    // Witnessed verification obstruction on empty worldline propagates.
    const obFeed = new MemoryConeFeed(LANE);
    pushPatch(obFeed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    obFeed.diverged.add('alice');
    expect(await new CurrentObservationAcquirer({ store: new InMemoryConeRecordStore(), feed: obFeed, scope: new LaneConeScope(LANE) }).acquire())
      .toBeInstanceOf(ConeWriterDivergedObstruction);

    // Witnessed extension obstruction on cached witness propagates.
    const extStore = new InMemoryConeRecordStore();
    const extFeed = new MemoryConeFeed(LANE);
    pushPatch(extFeed, new Patch({
      writer: 'alice', lamport: 1, context: { alice: 1 },
      ops: [new NodeAdd('n1', new Dot('alice', 1))],
    }));
    const extAcquirer = new CurrentObservationAcquirer({ store: extStore, feed: extFeed, scope: new LaneConeScope(LANE) });
    expect(await extAcquirer.acquire()).not.toBeInstanceOf(ConeObstruction);
    pushPatch(extFeed, new Patch({
      writer: 'alice', lamport: 2, context: { alice: 2 },
      ops: [new NodeAdd('n2', new Dot('alice', 2))],
    }));
    extFeed.diverged.add('alice');
    expect(await extAcquirer.acquire()).toBeInstanceOf(ConeWriterDivergedObstruction);
  });

  it('guards M-A-3 empty-repo race, M-A-4 cross-attempt writer deletion, R-4 monotone cached witness, and strand retry state', async () => {
    // M-A-3: Empty repo where T_1 = {} races T_2 = { bob: torn } -> Attempt 2 runs witnessed genesis verification and fails with E_DERIVATION_CAUSAL_GAP.
    const emptyStore = new InMemoryConeRecordStore();
    const emptyFeed = new MemoryConeFeed(LANE);
    const tornBob = pushPatch(emptyFeed, new Patch({
      writer: 'bob', lamport: 2, context: { alice: 1, bob: 1 },
      ops: [new NodeAdd('n2', new Dot('bob', 1))],
    }));
    let scanM3 = 0;
    vi.spyOn(emptyFeed, 'writerTips').mockImplementation(async () => (++scanM3 === 1 ? new Map() : new Map([['bob', tornBob.sha]])));
    const acquirerM3 = new CurrentObservationAcquirer({ store: emptyStore, feed: emptyFeed, scope: new LaneConeScope(LANE) });
    await expect(acquirerM3.acquire({ maxAttempts: 2 })).rejects.toMatchObject({ code: E_DERIVATION_CAUSAL_GAP });
    expect(await emptyStore.readBasis(ConeBasisHead.forLane(LANE))).toBeNull();

    // M-A-4: Attempt 1 T_2 observes dave; dave is deleted before Attempt 2 T_1 -> immediate E_WRITER_REF_DELETED.
    const m4Store = new InMemoryConeRecordStore();
    const m4Feed = new MemoryConeFeed(LANE);
    const a1 = pushPatch(m4Feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    const d1 = pushPatch(m4Feed, new Patch({ writer: 'dave', lamport: 1, context: { dave: 1 }, ops: [new NodeAdd('n2', new Dot('dave', 1))] }));
    let scanM4 = 0;
    vi.spyOn(m4Feed, 'writerTips').mockImplementation(async () => {
      scanM4 += 1;
      if (scanM4 === 1) { return new Map([['alice', a1.sha]]); }
      if (scanM4 === 2) { return new Map([['alice', a1.sha], ['dave', d1.sha]]); }
      return new Map([['alice', a1.sha]]);
    });
    const m4Outcome = await new CurrentObservationAcquirer({ store: m4Store, feed: m4Feed, scope: new LaneConeScope(LANE) }).acquire();
    expect(m4Outcome).toBeInstanceOf(ConeWriterDeletedObstruction);
    if (m4Outcome instanceof ConeWriterDeletedObstruction) {
      expect(m4Outcome.writerId).toBe('dave');
    }

    // R-4: Overlapping concurrent acquire() calls never regress #cachedWitness to an older lamport.
    const r4Store = new InMemoryConeRecordStore();
    const r4Feed = new MemoryConeFeed(LANE);
    const r1 = pushPatch(r4Feed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    const r2 = pushPatch(r4Feed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('n2', new Dot('alice', 2))] }));
    const r4Acquirer = new CurrentObservationAcquirer({ store: r4Store, feed: r4Feed, scope: new LaneConeScope(LANE) });
    let notifyParked!: () => void;
    const parked = new Promise<void>((resolve) => { notifyParked = resolve; });
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve; });
    let r4Call = 0;
    vi.spyOn(r4Feed, 'writerTips').mockImplementation(async () => {
      r4Call += 1;
      if (r4Call === 1) { return new Map([['alice', r1.sha]]); }
      if (r4Call === 2) { notifyParked(); await slowGate; return new Map([['alice', r1.sha]]); }
      return new Map([['alice', r2.sha]]);
    });
    const slowAcquire = r4Acquirer.acquire();
    await parked;
    const fast = await r4Acquirer.acquire();
    releaseSlow();
    await slowAcquire;
    expect(fast).not.toBeInstanceOf(ConeObstruction);
    // Subsequent acquire sees cached witness stayed at r2 (zero patchesAfter calls!) and reuses fast.witness verbatim.
    r4Feed.ranges.length = 0;
    const afterRace = await r4Acquirer.acquire();
    expect(afterRace).not.toBeInstanceOf(ConeObstruction);
    if (!(fast instanceof ConeObstruction) && !(afterRace instanceof ConeObstruction)) {
      expect(afterRace.witness).toBe(fast.witness);
    }
    expect(r4Feed.ranges).toEqual([]);

    // Non-worldline StrandConeScope retries sample-stale keeping workingBasis in state.
    const sStore = new InMemoryConeRecordStore();
    const sFeed = new MemoryConeFeed(LANE);
    const s1 = pushPatch(sFeed, new Patch({ writer: 'alice', lamport: 1, context: { alice: 1 }, ops: [new NodeAdd('n1', new Dot('alice', 1))] }));
    const s2 = pushPatch(sFeed, new Patch({ writer: 'alice', lamport: 2, context: { alice: 2 }, ops: [new NodeAdd('n2', new Dot('alice', 2))] }));
    const strandId = 'c'.repeat(64);
    const baseCone = ConeLaneBasis.ofStrandBase({ store: sStore, feed: sFeed, lane: LANE, strandId, baseFrontier: new Map([['alice', s1.sha]]) });
    let sPass = 0;
    const tipSource = new (class extends ConeTipSource {
      override async tips(): Promise<ReadonlyMap<string, string>> {
        sPass += 1;
        return sPass === 1 ? new Map([['alice', s1.sha]]) : new Map([['alice', s2.sha]]);
      }
    })();
    const strandScope = new StrandConeScope({ lane: LANE, strandId, tips: tipSource, base: baseCone });
    const strandAcquired = await new CurrentObservationAcquirer({ store: sStore, feed: sFeed, scope: strandScope }).acquire();
    expect(strandAcquired).not.toBeInstanceOf(ConeObstruction);

    // Diverged writer on strand scope returns ConeWriterDivergedObstruction via foldAcquisitionDelta.
    const s3 = pushPatch(sFeed, new Patch({ writer: 'alice', lamport: 3, context: { alice: 3 }, ops: [new NodeAdd('n3', new Dot('alice', 3))] }));
    sFeed.diverged.add('alice');
    const divergedStrand = new StrandConeScope({
      lane: LANE, strandId, base: baseCone,
      tips: new (class extends ConeTipSource { override async tips() { return new Map([['alice', s3.sha]]); } })(),
    });
    expect(await new CurrentObservationAcquirer({ store: sStore, feed: sFeed, scope: divergedStrand }).acquire())
      .toBeInstanceOf(ConeWriterDivergedObstruction);
  });

  it('excludes strand descriptor pins from ref-scan charges (#6), enforces strand owned-tip monotonicity/deletion (#7), and meters cold strand seeding (#8)', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const p1 = pushPatch(feed, new Patch({ writer: 'p1', lamport: 1, context: { p1: 1 }, ops: [new NodeAdd('p1', new Dot('p1', 1))] }));
    const p2 = pushPatch(feed, new Patch({ writer: 'p2', lamport: 1, context: { p2: 1 }, ops: [new NodeAdd('p2', new Dot('p2', 1))] }));
    const s1 = pushPatch(feed, new Patch({ writer: 's1', lamport: 1, context: { s1: 1 }, ops: [new NodeAdd('s1', new Dot('s1', 1))] }));
    const s2 = pushPatch(feed, new Patch({ writer: 's1', lamport: 2, context: { s1: 2 }, ops: [new NodeAdd('s2', new Dot('s1', 2))] }));
    const strandId = 'd'.repeat(64);
    const pinned = new Map([['p1', p1.sha], ['p2', p2.sha]]);
    const baseCone = ConeLaneBasis.ofStrandBase({ store, feed, lane: LANE, strandId, baseFrontier: pinned });

    // Thread #8: cold strand seed construction is metered under guard's maxPatchDecodes.
    const pinnedOnlySource = new (class extends ConeTipSource {
      override async tips(): Promise<ReadonlyMap<string, string>> { return new Map([...pinned, ['s1', s1.sha]]); }
      override async sampleTips(): Promise<ConeTipSample> {
        return { tips: new Map([...pinned, ['s1', s1.sha]]), ownedTips: new Map([['s1', s1.sha]]), scannedRefs: 1 };
      }
    })();
    const coldAcquirer = new CurrentObservationAcquirer({
      store, feed, scope: new StrandConeScope({ lane: LANE, strandId, tips: pinnedOnlySource, base: baseCone }),
    });
    await expect(coldAcquirer.acquire({ maxPatchDecodes: 1, maxRefEntriesScanned: 2 }))
      .rejects.toMatchObject({ code: E_RECOVERY_BUDGET_EXHAUSTED });
    // Thread #6: 2 pinned + 1 owned (scannedRefs=1 per pass -> 2 total) succeeds under maxRefEntriesScanned: 2 and maxPatchDecodes: 3!
    expect(await coldAcquirer.acquire({ maxPatchDecodes: 3, maxRefEntriesScanned: 2 }))
      .not.toBeInstanceOf(ConeObstruction);

    // Thread #7a: owned strand writer seen in Attempt 1 T_2 and deleted before Attempt 2 T_1 -> E_WRITER_REF_DELETED.
    let delAttempt = 0;
    const crossDelSource = new (class extends ConeTipSource {
      override async tips(): Promise<ReadonlyMap<string, string>> { return (await this.sampleTips()).tips; }
      override async sampleTips(): Promise<ConeTipSample> {
        delAttempt += 1;
        const owned = delAttempt === 2 ? new Map([['s1', s1.sha]]) : new Map<string, string>();
        return { tips: new Map([...pinned, ...owned]), ownedTips: owned, scannedRefs: owned.size };
      }
    })();
    const crossDelAcq = new CurrentObservationAcquirer({
      store, feed, scope: new StrandConeScope({ lane: LANE, strandId: 'e'.repeat(64), tips: crossDelSource, base: baseCone }),
    });
    expect(await crossDelAcq.acquire()).toMatchObject({ code: E_WRITER_REF_DELETED, writerId: 's1' });

    // Thread #7b: owned strand writer rolls back between Attempt 1 T_2 (s2) and Attempt 2 T_1 (s1) -> ConeWriterDivergedObstruction.
    let rbAttempt = 0;
    const crossRbSource = new (class extends ConeTipSource {
      override async tips(): Promise<ReadonlyMap<string, string>> { return (await this.sampleTips()).tips; }
      override async sampleTips(): Promise<ConeTipSample> {
        rbAttempt += 1;
        const sha = rbAttempt === 2 ? s2.sha : s1.sha;
        return { tips: new Map([...pinned, ['s1', sha]]), ownedTips: new Map([['s1', sha]]), scannedRefs: 1 };
      }
    })();
    const crossRbAcq = new CurrentObservationAcquirer({
      store, feed, scope: new StrandConeScope({ lane: LANE, strandId: 'f'.repeat(64), tips: crossRbSource, base: baseCone }),
    });
    expect(await crossRbAcq.acquire()).toBeInstanceOf(ConeWriterDivergedObstruction);

    // Thread #7c: owned strand writer rolls back directly between T_1 (s2) and T_2 (s1) -> ConeWriterDivergedObstruction.
    let directRb = 0;
    const directRbSource = new (class extends ConeTipSource {
      override async tips(): Promise<ReadonlyMap<string, string>> { return (await this.sampleTips()).tips; }
      override async sampleTips(): Promise<ConeTipSample> {
        directRb += 1;
        const sha = directRb === 1 ? s2.sha : s1.sha;
        return { tips: new Map([...pinned, ['s1', sha]]), ownedTips: new Map([['s1', sha]]), scannedRefs: 1 };
      }
    })();
    const directRbAcq = new CurrentObservationAcquirer({
      store, feed, scope: new StrandConeScope({ lane: LANE, strandId: '1'.repeat(64), tips: directRbSource, base: baseCone }),
    });
    expect(await directRbAcq.acquire()).toBeInstanceOf(ConeWriterDivergedObstruction);

    // R-32: CurrentObservationAcquirer passes { maxEntries: remaining + 1 } on T_1 and T_2 so T_2 throws RecoveryBudgetError instead of certifying a truncated tip set.
    const capStore = new InMemoryConeRecordStore();
    const capFeed = new MemoryConeFeed(LANE);
    capFeed.append('alice', [new NodeAdd('n1', new Dot('alice', 1))]);
    capFeed.append('bob', [new NodeAdd('n2', new Dot('bob', 1))]);
    const capOptions: Array<number | undefined> = [];
    const origTips = capFeed.writerTips.bind(capFeed);
    vi.spyOn(capFeed, 'writerTips').mockImplementation(async (lane, options) => {
      capOptions.push(options?.maxEntries);
      return await origTips(lane, options);
    });
    const capAcq = new CurrentObservationAcquirer({ store: capStore, feed: capFeed, scope: new LaneConeScope(LANE) });
    await expect(capAcq.acquire({ maxRefEntriesScanned: 2 })).rejects.toMatchObject({
      code: E_RECOVERY_BUDGET_EXHAUSTED,
      usage: expect.objectContaining({ refEntriesScanned: 3 }),
      limits: expect.objectContaining({ maxRefEntriesScanned: 2 }),
    });
    expect(capOptions).toEqual([3, 1]);
  });
});
