import { describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../../src/domain/errors/ConeRecordError.ts';
import ConeStoreUnavailableError from '../../../../../../src/domain/errors/ConeStoreUnavailableError.ts';
import PersistenceError from '../../../../../../src/domain/errors/PersistenceError.ts';
import ConeBasis from '../../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeBasisHead from '../../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeNodeRecord from '../../../../../../src/domain/services/cone/ConeNodeRecord.ts';
import ConeRecordKey from '../../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from '../../../../../../src/domain/services/cone/recovery/ConeDotPageUnavailableObstruction.ts';
import DotPageAwareRecordStore from '../../../../../../src/domain/services/cone/recovery/DotPageAwareRecordStore.ts';
import FrontierDerivationService from '../../../../../../src/domain/services/cone/recovery/FrontierDerivationService.ts';
import WitnessedFrontierDerivation from '../../../../../../src/domain/services/cone/recovery/WitnessedFrontierDerivation.ts';
import Patch from '../../../../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../../src/domain/types/ops/NodeAdd.ts';
import InMemoryConeRecordStore from '../../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../../helpers/MemoryConeFeed.ts';
import coneBasisFixture from '../../../../../helpers/coneBasisFixture.ts';

const LANE = 'events';

describe('DotPageAwareRecordStore', () => {
  it('validates inner store and delegates every ConeRecordStorePort operation transparently', async () => {
    // @ts-expect-error runtime guard for non-ConeRecordStorePort
    expect(() => new DotPageAwareRecordStore({})).toThrow(ConeRecordError);

    const inner = new InMemoryConeRecordStore();
    const wrapped = new DotPageAwareRecordStore(inner);
    expect(Object.isFrozen(wrapped)).toBe(true);
    expect(wrapped.recordLayout()).toBe(inner.recordLayout());

    const node = ConeNodeRecord.empty('n1');
    expect(wrapped.recordOverBound(node)).toBeNull();
    const root = await wrapped.writeRecords(ConeBasis.empty().root, [node]);
    const release = await wrapped.pinReadRoot(root);
    await release();

    const walked: string[] = [];
    for await (const rec of wrapped.walkFamily(root, 'node', () => true)) {
      walked.push(rec.key().toString());
    }
    expect(walked).toEqual([ConeRecordKey.forNode('n1').toString()]);

    const snap = await wrapped.readRecords(root, [ConeRecordKey.forNode('n1')]);
    expect(snap.node('n1').nodeId).toBe('n1');

    const head = ConeBasisHead.forLane(LANE);
    const basis = coneBasisFixture(root, ConeBasis.empty().frontier, ConeBasis.empty().ownedReferences);
    const stored = await wrapped.storeBasis(basis);
    expect((await wrapped.readBasisAt(head, stored.revision)).revision).toBe(stored.revision);
    expect(await wrapped.readBasis(head)).toBeNull();

    const published = await wrapped.publishBasis(head, basis, null);
    expect(published).not.toBeNull();
    expect((await wrapped.readBasis(head))?.revision).toBe(published?.revision);

    await wrapped.retainBasis(LANE, stored);
    expect((await wrapped.readRetainedBases(LANE)).map((entry) => entry.revision)).toEqual([stored.revision]);

    await wrapped.dropBasis(head);
    expect(await wrapped.readBasis(head)).toBeNull();
  });

  it('classifies pure-dot and mixed missing dot-page reads while preserving non-dot and transient errors', async () => {
    const inner = new InMemoryConeRecordStore();
    const wrapped = new DotPageAwareRecordStore(inner);
    const emptyRoot = ConeBasis.empty().root;
    const populatedRoot = await inner.writeRecords(emptyRoot, [ConeNodeRecord.empty('n1')]);
    const dotKey = ConeRecordKey.forDotPage('edge', 'alice', 1);
    const nodeKey = ConeRecordKey.forNode('n1');
    const readSpy = vi.spyOn(inner, 'readRecords');

    // Pure dot-key batch fails directly with E_CONE_DOT_PAGE_UNAVAILABLE (no redundant probe).
    readSpy.mockRejectedValueOnce(new PersistenceError('missing dot page', PersistenceError.E_MISSING_OBJECT));
    await expect(wrapped.readRecords(emptyRoot, [dotKey]))
      .rejects.toMatchObject({ code: E_CONE_DOT_PAGE_UNAVAILABLE, context: { root: '(empty)' } });
    expect(readSpy).toHaveBeenCalledTimes(1);

    // Mixed [dotKey, nodeKey] where dotKey is missing -> E_CONE_DOT_PAGE_UNAVAILABLE with populated root revision.
    readSpy.mockClear();
    readSpy.mockRejectedValueOnce(new PersistenceError('missing in mixed batch', PersistenceError.E_MISSING_OBJECT));
    readSpy.mockRejectedValueOnce(new PersistenceError('missing dot probe', PersistenceError.E_MISSING_OBJECT));
    await expect(wrapped.readRecords(populatedRoot, [nodeKey, dotKey]))
      .rejects.toMatchObject({ code: E_CONE_DOT_PAGE_UNAVAILABLE, context: { root: populatedRoot.revision() } });
    expect(readSpy).toHaveBeenCalledTimes(2);

    // Mixed [dotKey, nodeKey] where non-dot key is missing (dot probe succeeds) -> original PersistenceError preserved.
    readSpy.mockClear();
    const missingNode = new PersistenceError('missing node blob', PersistenceError.E_MISSING_OBJECT);
    readSpy.mockRejectedValueOnce(missingNode);
    readSpy.mockImplementationOnce(async (root, keys) => await InMemoryConeRecordStore.prototype.readRecords.call(inner, root, keys));
    await expect(wrapped.readRecords(populatedRoot, [nodeKey, dotKey])).rejects.toBe(missingNode);

    // Mixed batch whose dot probe hits a transient ConeStoreUnavailableError propagates that transient error.
    const transient = new ConeStoreUnavailableError('read a blob', new PersistenceError('io', PersistenceError.E_REF_IO));
    readSpy.mockRejectedValueOnce(missingNode);
    readSpy.mockRejectedValueOnce(transient);
    await expect(wrapped.readRecords(populatedRoot, [nodeKey, dotKey])).rejects.toBe(transient);

    // Pure non-dot batch rethrows original PersistenceError without probing.
    readSpy.mockClear();
    readSpy.mockRejectedValueOnce(missingNode);
    await expect(wrapped.readRecords(populatedRoot, [nodeKey])).rejects.toBe(missingNode);
    expect(readSpy).toHaveBeenCalledTimes(1);

    // Non-E_MISSING_OBJECT PersistenceError rethrows unchanged.
    const refIo = new PersistenceError('ref io', PersistenceError.E_REF_IO);
    readSpy.mockRejectedValueOnce(refIo);
    await expect(wrapped.readRecords(populatedRoot, [dotKey])).rejects.toBe(refIo);
    readSpy.mockRestore();
  });

  it('catches dynamic missing ConeDotPage on a different page than the incoming patch dot during extendCoverage', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    // h0 adds edge e1 on page 1 (counter 300 > 256).
    const a1 = new PatchEntry({
      sha: '1'.repeat(40),
      patch: new Patch({
        writer: 'alice',
        lamport: 1,
        context: { alice: 300 },
        ops: [
          new NodeAdd('n1', new Dot('alice', 298)),
          new NodeAdd('n2', new Dot('alice', 299)),
          new EdgeAdd({ from: 'n1', to: 'n2', label: 'rel', dot: new Dot('alice', 300) }),
        ],
      }),
    });
    // Delta a2 adds the same edge with counter 1 (page 0), replacing page 1's representative in ConeSelectionIndexer.
    const a2 = new PatchEntry({
      sha: '2'.repeat(40),
      patch: new Patch({
        writer: 'alice',
        lamport: 2,
        context: { alice: 300 },
        ops: [new EdgeAdd({ from: 'n1', to: 'n2', label: 'rel', dot: new Dot('alice', 1) })],
      }),
    });
    feed.chains.set('alice', [a1]);

    const service = new FrontierDerivationService({ lane: LANE, store, feed });
    const h0 = await service.verifyWitnessedFrontier({ frontier: new Map([['alice', a1.sha]]) });
    if (!(h0 instanceof WitnessedFrontierDerivation)) { throw new Error('expected WitnessedFrontierDerivation'); }

    feed.chains.set('alice', [a1, a2]);
    const page1EdgeKey = ConeRecordKey.forDotPage('edge', 'alice', 1).toString();
    const readSpy = vi.spyOn(store, 'readRecords').mockImplementation(async (root, keys) => {
      if (keys.some((key) => key.toString() === page1EdgeKey)) {
        throw new PersistenceError('missing dynamic page-1 dot blob', PersistenceError.E_MISSING_OBJECT);
      }
      return await InMemoryConeRecordStore.prototype.readRecords.call(store, root, keys);
    });
    const storeBasisSpy = vi.spyOn(store, 'storeBasis');
    try {
      const outcome = await service.extendCoverage({
        predecessor: h0,
        frontier: new Map([['alice', a2.sha]]),
      });
      expect(outcome).toBeInstanceOf(ConeDotPageUnavailableObstruction);
      if (outcome instanceof ConeDotPageUnavailableObstruction) {
        expect(outcome.code).toBe(E_CONE_DOT_PAGE_UNAVAILABLE);
        expect(outcome.detail).toContain('missing dynamic page-1 dot blob');
      }
      expect(storeBasisSpy).not.toHaveBeenCalled();
    } finally {
      readSpy.mockRestore();
      storeBasisSpy.mockRestore();
    }
  });
});
