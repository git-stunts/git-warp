import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ReferenceAdmissionPolicy from '../../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import ConeBasis from '../../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeFrontier from '../../../../../../src/domain/services/cone/ConeFrontier.ts';
import ConeObstruction from '../../../../../../src/domain/services/cone/ConeObstruction.ts';
import ConeOwnedReferenceObstruction from '../../../../../../src/domain/services/cone/ConeOwnedReferenceObstruction.ts';
import ConeReader from '../../../../../../src/domain/services/cone/ConeReader.ts';
import ConeWriterDivergedObstruction from '../../../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeWriterPatches from '../../../../../../src/domain/services/cone/ConeWriterPatches.ts';
import ConeWriterPosition from '../../../../../../src/domain/services/cone/ConeWriterPosition.ts';
import FrontierDerivationService from '../../../../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import VerifiedDerivationRecord from '../../../../../../src/domain/services/cone/recovery/VerifiedDerivationRecord.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../../../../../src/domain/services/state/DerivedBasisAdmissionEpoch.ts';
import AttachmentKey from '../../../../../../src/domain/graph/AttachmentKey.ts';
import NodeRecord from '../../../../../../src/domain/graph/NodeRecord.ts';
import GraphIdentity from '../../../../../../src/domain/graph/reference/GraphIdentity.ts';
import OwnedReferenceActivation from '../../../../../../src/domain/graph/reference/OwnedReferenceActivation.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../../src/domain/types/ops/NodePropSet.ts';
import ReferenceAttach from '../../../../../../src/domain/types/ops/ReferenceAttach.ts';
import { buildConeDerivationRef } from '../../../../../../src/domain/utils/ConeRefLayout.ts';
import { CborCodec } from '../../../../../../src/infrastructure/codecs/CborCodec.ts';
import ConeRecordCborCodec from '../../../../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { owned } from '../../../../../helpers/graphReferenceFixtures.ts';
import InMemoryConeRecordStore from '../../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../../helpers/MemoryConeFeed.ts';

const RECORD_CODEC = new ConeRecordCborCodec(new CborCodec());

function normalizedRecords(store: InMemoryConeRecordStore, record: VerifiedDerivationRecord): ReadonlyArray<readonly [string, Uint8Array]> {
  return store.allRecords(record.root)
    .map((entry) => [entry.key().toString(), RECORD_CODEC.encode(entry)] as const)
    .sort(([left], [right]) => left.localeCompare(right));
}

const LANE = 'events';
const HEAD = ConeBasisHead.forLane(LANE);

describe('FrontierDerivationService', () => {
  it('replays a pinned frontier from genesis and anchors an isolated derivation ref without mutating cone/head', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = feed.append('alice', [new NodeAdd('n1', new Dot('alice', 1)), new NodePropSet('n1', 'v', 'a1')]);
    const b1 = feed.append('bob', [new NodeAdd('n2', new Dot('bob', 1)), new NodePropSet('n2', 'v', 'b1')]);
    const anchored = new Map<string, string>();
    const readBasis = vi.spyOn(store, 'readBasis');
    const publishBasis = vi.spyOn(store, 'publishBasis');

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

    const frontier = new Map([['alice', a1.sha], ['bob', b1.sha]]);
    const pinnedSnapshot = new Map(frontier);
    const result = await service.verifyFrontier({
      frontier,
      derivationId: 'cut-1',
      onBeforeFinalize: async () => {
        // Concurrent live writer advance and caller Map mutation must not invalidate the pinned snapshot.
        const a2 = feed.append('alice', [new NodeAdd('n3', new Dot('alice', 2))]);
        frontier.set('alice', a2.sha);
      },
    });

    expect(result).toBeInstanceOf(VerifiedDerivationRecord);
    if (!(result instanceof VerifiedDerivationRecord)) { throw new Error('expected VerifiedDerivationRecord'); }
    expect(result.lane).toBe(LANE);
    expect(result.derivationId).toBe('cut-1');
    expect(result.derivationRef).toBe(buildConeDerivationRef(LANE, 'cut-1'));
    expect(result.admissionLaw).toBe(DERIVED_BASIS_ADMISSION_EPOCH);
    expect(result.patchesValidated).toBe(2);
    expect(result.basis.writerHeads()).toEqual(pinnedSnapshot);
    expect(anchored.get(buildConeDerivationRef(LANE, 'cut-1'))).toBe(result.revision);
    expect(readBasis).not.toHaveBeenCalled();
    expect(publishBasis).not.toHaveBeenCalled();
    expect(await store.readBasis(HEAD)).toBeNull();
  });

  it('snapshots callerFrontier synchronously before feed.patchesAfter resolves', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = feed.append('alice', [new NodeAdd('n1', new Dot('alice', 1))]);
    const b1 = feed.append('bob', [new NodeAdd('n2', new Dot('bob', 1))]);
    const c1 = feed.append('carol', [new NodeAdd('n3', new Dot('carol', 1))]);

    const callerFrontier = new Map([['alice', a1.sha], ['bob', b1.sha]]);
    const initialSnapshot = new Map(callerFrontier);
    let mutated = false;
    const patchesAfterSpy = vi.spyOn(feed, 'patchesAfter').mockImplementation(async (lane, writerId, range) => {
      if (!mutated) {
        mutated = true;
        const a2 = feed.append('alice', [new NodeAdd('n4', new Dot('alice', 2))]);
        callerFrontier.set('alice', a2.sha);
        callerFrontier.set('carol', c1.sha);
        callerFrontier.delete('bob');
      }
      return await MemoryConeFeed.prototype.patchesAfter.call(feed, lane, writerId, range);
    });

    const result = await new FrontierDerivationService({ lane: LANE, store, feed }).verifyFrontier({
      frontier: callerFrontier,
    });
    patchesAfterSpy.mockRestore();

    expect(mutated).toBe(true);
    expect(result).toBeInstanceOf(VerifiedDerivationRecord);
    if (!(result instanceof VerifiedDerivationRecord)) { throw new Error('expected VerifiedDerivationRecord'); }
    expect(result.basis.writerHeads()).toEqual(initialSnapshot);
    expect(result.patchesValidated).toBe(2);
  });

  it('produces identical physical roots regardless of writer fold order and enforces transitive partial writerOrder', async () => {
    const storeA = new InMemoryConeRecordStore();
    const storeB = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = feed.append('alice', [new NodeAdd('shared', new Dot('alice', 1)), new NodePropSet('shared', 'k', 'from-a')]);
    const b1 = feed.append('bob', [new NodeAdd('shared', new Dot('bob', 1)), new NodePropSet('shared', 'k', 'from-b')]);
    const c1 = feed.append('carol', [new NodeAdd('c', new Dot('carol', 1))]);
    const d1 = feed.append('dave', [new NodeAdd('d', new Dot('dave', 1))]);
    const frontier = new Map([['alice', a1.sha], ['bob', b1.sha], ['carol', c1.sha], ['dave', d1.sha]]);

    const first = await new FrontierDerivationService({ lane: LANE, store: storeA, feed }).verifyFrontier({
      frontier,
      writerOrder: ['alice', 'bob', 'carol', 'dave'],
    });
    const second = await new FrontierDerivationService({ lane: LANE, store: storeB, feed }).verifyFrontier({
      frontier,
      writerOrder: ['dave', 'carol', 'bob', 'alice'],
      derivationLaw: 'cone-record-trie/custom',
    });

    const observedOrder: string[] = [];
    const patchesAfterSpy = vi.spyOn(feed, 'patchesAfter').mockImplementation(async (lane, writerId, range) => {
      observedOrder.push(writerId);
      return await MemoryConeFeed.prototype.patchesAfter.call(feed, lane, writerId, range);
    });
    const storePartial = new InMemoryConeRecordStore();
    const partialOrder = await new FrontierDerivationService({ lane: LANE, store: storePartial, feed }).verifyFrontier({
      frontier,
      writerOrder: ['carol', 'alice'],
    });
    patchesAfterSpy.mockRestore();

    expect(observedOrder).toEqual(['carol', 'alice', 'bob', 'dave']);
    expect(first).toBeInstanceOf(VerifiedDerivationRecord);
    expect(second).toBeInstanceOf(VerifiedDerivationRecord);
    expect(partialOrder).toBeInstanceOf(VerifiedDerivationRecord);
    if (!(first instanceof VerifiedDerivationRecord) || !(second instanceof VerifiedDerivationRecord) || !(partialOrder instanceof VerifiedDerivationRecord)) {
      throw new Error('expected VerifiedDerivationRecord');
    }
    expect(normalizedRecords(storeA, first)).toEqual(normalizedRecords(storeB, second));
    expect(normalizedRecords(storeA, first)).toEqual(normalizedRecords(storePartial, partialOrder));
    expect(second.derivationLaw).toBe('cone-record-trie/custom');
  });

  it('tracks owned-reference marks under open admission, returns fold obstructions under closed admission, and fails closed on unsupported admissionLaw', async () => {
    const feed = new MemoryConeFeed(LANE);
    const addOp = new NodeAdd('doc:1', new Dot('alice', 1));
    const refOp = new ReferenceAttach({
      graph: new GraphIdentity(LANE),
      owner: NodeRecord.fromLegacyNodeId('doc:1'),
      slot: new AttachmentKey('child'),
      reference: owned('team/child'),
      observed: ['alice:1'],
      dots: [new Dot('alice', 2)],
    });
    const a1 = feed.append('alice', [addOp, refOp]);
    const frontier = new Map([['alice', a1.sha]]);

    const closed = await new FrontierDerivationService({
      lane: LANE,
      store: new InMemoryConeRecordStore(),
      feed,
      admission: ReferenceAdmissionPolicy.CURRENT,
    }).verifyFrontier({ frontier });
    expect(closed).toBeInstanceOf(ConeOwnedReferenceObstruction);

    const open = await new FrontierDerivationService({
      lane: LANE,
      store: new InMemoryConeRecordStore(),
      feed,
      admission: ReferenceAdmissionPolicy.of(OwnedReferenceActivation.forState({ open: true })),
    }).verifyFrontier({ frontier });
    expect(open).toBeInstanceOf(VerifiedDerivationRecord);
    if (open instanceof VerifiedDerivationRecord) {
      expect(open.ownedReferences.holdsOwnedFacts).toBe(true);
    }

    const legacyStore = new InMemoryConeRecordStore();
    const storeBasisSpy = vi.spyOn(legacyStore, 'storeBasis');
    const anchorSpy = vi.fn();
    await expect(new FrontierDerivationService({
      lane: LANE,
      store: legacyStore,
      feed,
      anchorDerivation: anchorSpy,
    }).verifyFrontier({
      frontier,
      derivationId: 'bad-law',
      admissionLaw: 'legacy-unverified/0',
    })).rejects.toMatchObject({ code: 'E_UNSUPPORTED_ADMISSION_LAW' });
    for (const badDerivationLaw of ['', '   ', ' custom ', ' cone-record-trie/7 ']) {
      await expect(new FrontierDerivationService({
        lane: LANE,
        store: legacyStore,
        feed,
        anchorDerivation: anchorSpy,
      }).verifyFrontier({
        frontier,
        derivationId: 'invalid-derivation-law',
        derivationLaw: badDerivationLaw,
      })).rejects.toMatchObject({ code: 'E_CONE_RECORD_INVALID' });
    }
    expect(storeBasisSpy).not.toHaveBeenCalled();
    expect(anchorSpy).not.toHaveBeenCalled();
  });

  it('preserves strand pinned-base implicit observations and refuses strand frontiers without strandBase', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const baseSha = '1'.repeat(40);
    const strandSha = '2'.repeat(40);
    const strandWriter = `@w.alice@s.${'a'.repeat(64)}`;
    feed.chains.set('alice', [
      new PatchEntry({
        sha: baseSha,
        patch: new Patch({
          writer: 'alice',
          lamport: 4,
          context: {},
          ops: [new NodeAdd('n', new Dot('alice', 1)), new NodePropSet('n', 'title', 'base')],
        }),
      }),
    ]);
    feed.chains.set(strandWriter, [
      new PatchEntry({
        sha: strandSha,
        patch: new Patch({
          writer: strandWriter,
          lamport: 5,
          context: {},
          ops: [new NodePropSet('n', 'title', 'strand')],
        }),
      }),
    ]);

    const storeBasisSpy = vi.spyOn(store, 'storeBasis');
    const anchorSpy = vi.fn();
    const service = new FrontierDerivationService({ lane: LANE, store, feed, anchorDerivation: anchorSpy });
    const frontier = new Map([['alice', baseSha], [strandWriter, strandSha]]);

    await expect(service.verifyFrontier({ frontier, derivationId: 'missing-base' }))
      .rejects.toMatchObject({ code: 'E_STRAND_BASE_REQUIRED' });
    const badBase = JSON.parse('{}');
    await expect(service.verifyFrontier({ frontier, strandBase: badBase }))
      .rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });
    expect(storeBasisSpy).not.toHaveBeenCalled();
    expect(anchorSpy).not.toHaveBeenCalled();

    const strandBase = ConeFrontier.empty().advanced('alice', new ConeWriterPosition(baseSha, 4));
    const derived = await service.verifyFrontier({ frontier, strandBase, writerOrder: ['alice', strandWriter] });
    expect(derived).toBeInstanceOf(VerifiedDerivationRecord);
    if (!(derived instanceof VerifiedDerivationRecord)) { throw new Error('expected VerifiedDerivationRecord'); }
    const members = (await new ConeReader(store).node(derived.root, 'n')).concurrency.register('title').members;
    expect(members.map((member) => [member.value, member.causal])).toEqual([['strand', true]]);
  });

  it('refuses foreign add dots without storing or anchoring and returns obstructions cleanly', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const badSha = 'f'.repeat(40);
    feed.chains.set('alice', [
      new PatchEntry({
        sha: badSha,
        patch: new Patch({ writer: 'alice', lamport: 1, context: {}, ops: [new NodeAdd('n1', new Dot('bob', 1))] }),
      }),
    ]);
    const anchor = vi.fn();
    const storeBasis = vi.spyOn(store, 'storeBasis');
    const service = new FrontierDerivationService({ lane: LANE, store, feed, anchorDerivation: anchor });

    await expect(service.verifyFrontier({
      frontier: new Map([['alice', badSha]]),
      derivationId: 'bad',
    })).rejects.toMatchObject({ code: 'E_PATCH_FOREIGN_ADD_DOT' });
    expect(storeBasis).not.toHaveBeenCalled();
    expect(anchor).not.toHaveBeenCalled();

    // Diverged writer chain returns ConeObstruction without anchoring.
    const valid = feed.append('carol', [new NodeAdd('c1', new Dot('carol', 1))]);
    feed.diverged.add('carol');
    const obstructed = await service.verifyFrontier({
      frontier: new Map([['carol', valid.sha]]),
      derivationId: 'diverged',
    });
    expect(obstructed).toBeInstanceOf(ConeObstruction);
    expect(obstructed).toBeInstanceOf(ConeWriterDivergedObstruction);
    expect(anchor).not.toHaveBeenCalled();
  });

  it('refuses frontier replay mismatch and missing anchor callback when derivationId is provided', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = feed.append('alice', [new NodeAdd('n1', new Dot('alice', 1))]);
    const service = new FrontierDerivationService({ lane: LANE, store, feed });

    await expect(service.verifyFrontier({
      frontier: new Map([['alice', 'e'.repeat(40)]]),
    })).rejects.toMatchObject({ code: 'E_CONE_REBUILD_FRONTIER' });

    // Same writer cardinality with mismatched replayed tip SHA also fails with E_CONE_REBUILD_FRONTIER.
    const mismatchedFeed = new MemoryConeFeed(LANE);
    const actualEntry = mismatchedFeed.append('alice', [new NodeAdd('n1', new Dot('alice', 1))]);
    vi.spyOn(mismatchedFeed, 'patchesAfter').mockResolvedValueOnce(new ConeWriterPatches('alice', [actualEntry]));
    await expect(new FrontierDerivationService({
      lane: LANE,
      store: new InMemoryConeRecordStore(),
      feed: mismatchedFeed,
    }).verifyFrontier({
      frontier: new Map([['alice', 'd'.repeat(40)]]),
    })).rejects.toMatchObject({ code: 'E_CONE_REBUILD_FRONTIER' });

    await expect(service.verifyFrontier({
      frontier: new Map([['alice', a1.sha]]),
      derivationId: 'needs-anchor',
    })).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT' });

    const unanchored = await service.verifyFrontier({ frontier: new Map() });
    expect(unanchored).toBeInstanceOf(VerifiedDerivationRecord);
    if (unanchored instanceof VerifiedDerivationRecord) {
      expect(unanchored.basis.equals(ConeBasis.empty())).toBe(true);
    }
  });
});
