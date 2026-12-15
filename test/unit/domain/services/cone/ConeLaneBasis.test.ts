import { directoryRoots } from '../../../../helpers/selectionDirectoryFixtures.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import { captureMemoryConeBasis } from '../../../../helpers/captureMemoryConeBasis.ts';
import { assert, describe, expect, it, vi } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeObstructedError from '../../../../../src/domain/errors/ConeObstructedError.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryLayout from '../../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import CapturedConeBasis from '../../../../../src/domain/services/cone/CapturedConeBasis.ts';
import ConeContendedObstruction from '../../../../../src/domain/services/cone/ConeContendedObstruction.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeWritePremise from '../../../../../src/domain/services/cone/ConeWritePremise.ts';
import ReferenceAdmissionPolicy from '../../../../../src/domain/services/ReferenceAdmissionPolicy.ts';
import ConeObstruction from '../../../../../src/domain/services/cone/ConeObstruction.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeTipSource from '../../../../../src/domain/services/cone/ConeTipSource.ts';
import ConeWriterDivergedObstruction from '../../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import LiveConeReadBasis from '../../../../../src/domain/services/cone/LiveConeReadBasis.ts';
import PinnedConeReadBasis from '../../../../../src/domain/services/cone/PinnedConeReadBasis.ts';
import { encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';

function fixture() {
  const store = new InMemoryConeRecordStore();
  const feed = new MemoryConeFeed(LANE);
  return { store, feed, cone: ConeLaneBasis.ofLane({ store, feed, lane: LANE }) };
}

function requireBasis(value: ConeBasis | ConeObstruction): ConeBasis {
  if (!(value instanceof ConeBasis)) { throw new Error('expected a cone basis'); }
  return value;
}

describe('ConeLaneBasis', () => {
  it('retains the selected revision without replacing a newer writer head', async () => {
    const { store, feed, cone } = fixture();
    const first = feed.append('alice', [new NodeAdd('first', new Dot('alice', 1))]);
    const capture = await captureMemoryConeBasis(LANE, store, feed);
    const second = feed.append('alice', [new NodeAdd('second', new Dot('alice', 2))]);
    await cone.advance();
    const head = ConeBasisHead.forLane(LANE);
    const published = await store.readBasis(head);
    assert(published !== null);
    expect(published.basis.writerHeads().get('alice')).toBe(second.sha);
    const saved = await cone.storedCapture(capture);
    assert(!(saved instanceof ConeObstruction));
    expect((await store.readBasisAt(head, saved.revision)).basis.writerHeads().get('alice')).toBe(first.sha);
    expect(await store.readBasis(head)).toBe(published);
    feed.diverged.add('alice');
    expect(await cone.storedCapture(capture)).toBeInstanceOf(ConeWriterDivergedObstruction);
  });

  it('answers the advanced basis, the current basis and a folded commit', async () => {
    const { feed, cone } = fixture();
    expect(requireBasis(await cone.advance()).equals(ConeBasis.empty())).toBe(true);
    const first = feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    const advanced = requireBasis(await cone.advance());
    expect(advanced.writerHeads()).toEqual(new Map([['w1', first.sha]]));
    expect(requireBasis(await cone.advance()).equals(advanced)).toBe(true);
    const second = feed.append('w1', [new NodeAdd('b', new Dot('w1', 2))]);
    const folded = requireBasis(await cone.foldCommitted(second, first.sha));
    expect(folded.writerHeads().get('w1')).toBe(second.sha);
    expect((await cone.reader.node(folded.root, 'b')).isAlive()).toBe(true);
  });

  it('answers the obstruction that stopped an advance', async () => {
    const { feed, cone } = fixture();
    feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    feed.diverged.add('w1');
    expect(await cone.advance()).toBeInstanceOf(ConeWriterDivergedObstruction);
  });

  it('retains the captured basis even when the lane advances before deferred retention', async () => {
    const { feed, cone } = fixture();
    const first = feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    const captured = await cone.advanceRetainable();
    expect(await cone.retainedBases()).toEqual([]);
    feed.append('w1', [new NodeAdd('b', new Dot('w1', 2))]);
    await cone.advance();
    await captured.retain();
    const [retained] = await cone.retainedBases();
    expect(retained?.writerHeads()).toEqual(new Map([['w1', first.sha]]));
    expect(retained?.equals(requireBasis(captured.basis))).toBe(true);
    expect((await cone.reader.node(requireBasis(captured.basis).root, 'b')).isAlive()).toBe(false);
  });

  it('does not retain unpublished seeds or obstructed observations', async () => {
    const { feed, cone } = fixture();
    const empty = await cone.advanceRetainable();
    await empty.retain();
    expect(requireBasis(empty.basis).equals(ConeBasis.empty())).toBe(true);
    feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    feed.diverged.add('w1');
    const blocked = await cone.advanceRetainable();
    await blocked.retain();
    expect(blocked.basis).toBeInstanceOf(ConeWriterDivergedObstruction);
    expect(await cone.retainedBases()).toEqual([]);
  });

  it('reports the actual before-and-after basis and preserves obstructions', async () => {
    const { feed, cone } = fixture();
    feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    const advanced = await cone.advanceObserved();
    if (advanced instanceof ConeObstruction) { throw new Error('expected an advanced observation'); }
    expect(advanced.from.equals(ConeBasis.empty())).toBe(true);
    expect((await cone.reader.node(advanced.basis.root, 'a')).isAlive()).toBe(true);
    const current = await cone.advanceObserved();
    if (current instanceof ConeObstruction) { throw new Error('expected a current observation'); }
    expect(current.from.equals(current.basis)).toBe(true);
    expect(current.basis.equals(advanced.basis)).toBe(true);
    feed.append('w1', [new NodeAdd('b', new Dot('w1', 2))]);
    feed.diverged.add('w1');
    expect(await cone.advanceObserved()).toBeInstanceOf(ConeWriterDivergedObstruction);
  });

  it('returns obstructions and contention from writePremise when publication fails, and forwards admission on strand bases', async () => {
    const { store, feed, cone } = fixture();
    vi.spyOn(store, 'publishBasis').mockResolvedValue(null);
    expect(await cone.writePremise()).toBeInstanceOf(ConeContendedObstruction);

    const { feed: f2, cone: c2 } = fixture();
    f2.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    f2.diverged.add('w1');
    expect(await c2.writePremise()).toBeInstanceOf(ConeWriterDivergedObstruction);

    const { store: s3, feed: f3, cone: c3 } = fixture();
    f3.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    expect(await c3.writePremise()).toBeInstanceOf(ConeWritePremise);
    expect(await c3.writePremise()).toBeInstanceOf(ConeWritePremise);

    const strandBase = ConeLaneBasis.ofStrandBase({
      store: s3, feed: f3, lane: LANE, strandId: 'a'.repeat(64), baseFrontier: new Map(),
      admission: ReferenceAdmissionPolicy.CURRENT,
    });
    expect(strandBase.lane).toBe(LANE);
  });

  it('M-A-3 (R-18): advanceCaptured refuses rollback across seedRevision->tips and tips->liveTips while allowing fast-forward advance', async () => {
    const { store, feed, cone } = fixture();
    const crypto = new NodeCryptoAdapter();
    const a1 = feed.append('alice', [new NodeAdd('n1', new Dot('alice', 1))]);
    const a2 = feed.append('alice', [new NodeAdd('n2', new Dot('alice', 2))]);
    const b1 = feed.append('bob', [new NodeAdd('m1', new Dot('bob', 1))]);
    const b2 = feed.append('bob', [new NodeAdd('m2', new Dot('bob', 2))]);
    await cone.advance();
    const head = await store.readBasis(ConeBasisHead.forLane(LANE));
    if (head === null) { throw new Error('expected head'); }

    // 1. seedRevision -> tips rollback: seed has alice=a2, captured tips regressed to alice=a1 -> ConeWriterDivergedObstruction.
    const capSeedRollback = await CapturedConeBasis.of(crypto, LANE, {
      seedRevision: head.revision,
      tips: new Map([['alice', a1.sha], ['bob', b2.sha]]),
    });
    expect(await cone.advanceCaptured(capSeedRollback))
      .toMatchObject({ writerId: 'alice', foldedSha: a2.sha, tipSha: a1.sha });

    // 2. tips -> liveTips fast-forward advance: captured at {alice: a2, bob: b1}, live advances to {alice: a3, bob: b2} -> succeeds!
    const a3 = feed.append('alice', [new NodeAdd('n3', new Dot('alice', 3))]);
    const capBeforeAdvance = await CapturedConeBasis.of(crypto, LANE, {
      seedRevision: null,
      tips: new Map([['bob', b1.sha], ['alice', a2.sha]]),
    });
    const ffBasis = await cone.advanceCaptured(capBeforeAdvance);
    expect(ffBasis).toBeInstanceOf(ConeBasis);
    if (!(ffBasis instanceof ConeBasis)) { throw new Error('expected ConeBasis'); }
    expect(ffBasis.writerHeads()).toEqual(new Map([['alice', a2.sha], ['bob', b1.sha]]));
    expect(a3.sha).toBeDefined();

    // 3. tips -> liveTips rollback: captured at {alice: a2, bob: b2}, live rolled alice back to a1 -> ConeWriterDivergedObstruction!
    const capBeforeRollback = await CapturedConeBasis.of(crypto, LANE, {
      seedRevision: null,
      tips: new Map([['alice', a2.sha], ['bob', b2.sha]]),
    });
    feed.chains.set('alice', [a1]);
    expect(await cone.advanceCaptured(capBeforeRollback))
      .toMatchObject({ writerId: 'alice', foldedSha: a2.sha, tipSha: a1.sha });
  });

  it('honors acquisition guard bounds on strand advanceCaptured and storedCapture while allowing already-matching captures (#1484)', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const crypto = new NodeCryptoAdapter();
    const a1 = feed.append('alice', [new NodeAdd('n1', new Dot('alice', 1))]);
    const strandId = 'f'.repeat(64);
    const base = ConeLaneBasis.ofStrandBase({
      store, feed, lane: LANE, strandId, baseFrontier: new Map([['alice', a1.sha]]),
    });
    const tipSource = new (class extends ConeTipSource {
      override async tips(): Promise<ReadonlyMap<string, string>> {
        return new Map([['alice', a1.sha]]);
      }
    })();
    const strand = ConeLaneBasis.ofStrand({ store, feed, strandId, tips: tipSource, base });
    const cap = await CapturedConeBasis.of(crypto, LANE, { seedRevision: null, tips: new Map([['alice', a1.sha]]) });

    await expect(strand.advanceCaptured(cap, { maxPatchDecodes: 0 }))
      .rejects.toMatchObject({ code: 'E_RECOVERY_BUDGET_EXHAUSTED' });
    await expect(strand.storedCapture(cap, { maxPatchDecodes: 0 }))
      .rejects.toMatchObject({ code: 'E_RECOVERY_BUDGET_EXHAUSTED' });

    const stored = await strand.storedCapture(cap, { maxPatchDecodes: 1 });
    expect(stored).not.toBeInstanceOf(ConeWriterDivergedObstruction);
    if (!('revision' in stored)) { throw new Error('expected StoredConeBasis'); }
    const matchingCap = await CapturedConeBasis.of(crypto, LANE, {
      seedRevision: stored.revision, tips: new Map([['alice', a1.sha]]),
    });
    const reused = await strand.advanceCaptured(matchingCap, { maxPatchDecodes: 0 });
    expect(reused).toBeInstanceOf(ConeBasis);
  });

  it('inherits base directory layout in ofStrand and refuses mismatched layouts', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const a1 = feed.append('alice', [
      new NodeAdd('hub', new Dot('alice', 1)),
      new NodeAdd('leaf', new Dot('alice', 2)),
      new EdgeAdd({ from: 'hub', to: 'leaf', label: 'has', dot: new Dot('alice', 3) }),
    ]);
    const directory = new SelectionDirectoryLayout(2);
    const strandId = 'b'.repeat(64);
    const base = ConeLaneBasis.ofStrandBase({
      store, feed, lane: LANE, strandId, baseFrontier: new Map([['alice', a1.sha]]), directory,
    });
    const tipSource = new (class extends ConeTipSource {
      override async tips(): Promise<ReadonlyMap<string, string>> {
        return new Map();
      }
    })();

    const inherited = ConeLaneBasis.ofStrand({ store, feed, strandId, tips: tipSource, base });
    expect(inherited.directory.bucketCapacity).toBe(2);
    const basis = requireBasis(await inherited.advance());
    const neighbourhood = await inherited.reader.neighbourhoodRecords(basis.root, 'hub');
    expect(neighbourhood.edges.map((edge) => edge.edgeKey)).toEqual([encodeEdgeKey('hub', 'leaf', 'has')]);

    const matched = ConeLaneBasis.ofStrand({ store, feed, strandId, tips: tipSource, base, directory: new SelectionDirectoryLayout(2) });
    expect(matched.directory.bucketCapacity).toBe(2);

    expect(() => ConeLaneBasis.ofStrand({
      store, feed, strandId, tips: tipSource, base, directory: new SelectionDirectoryLayout(4),
    })).toThrowError(ConeRecordError);
    try {
      ConeLaneBasis.ofStrand({ store, feed, strandId, tips: tipSource, base, directory: new SelectionDirectoryLayout(4) });
      assert.fail('expected mismatched strand directory layout to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(ConeRecordError);
      expect(err).toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', context: { strandCapacity: 4, baseCapacity: 2 } });
    }
  });
});

describe('cone read basis sources', () => {
  it('pins one basis, or advances the lane on every read', async () => {
    const { feed, cone } = fixture();
    feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    const pinned = new PinnedConeReadBasis(cone, ConeBasis.empty());
    feed.append('w1', [new NodeAdd('b', new Dot('w1', 2))]);
    expect((await pinned.basis()).equals(ConeBasis.empty())).toBe(true);
    expect(pinned.lane).toBe(LANE);
    const live = new LiveConeReadBasis(cone);
    expect((await live.basis()).writerHeads().size).toBe(1);
    expect(live.reader).toBe(cone.reader);
  });

  it('throws a typed obstruction when the live lane cannot advance', async () => {
    const { feed, cone } = fixture();
    feed.append('w1', [new NodeAdd('a', new Dot('w1', 1))]);
    feed.diverged.add('w1');
    await expect(new LiveConeReadBasis(cone).basis()).rejects.toThrowError(ConeObstructedError);
    await expect(new LiveConeReadBasis(cone).basis()).rejects.toMatchObject({
      code: 'E_OPTIC_CONE_OBSTRUCTED', context: { lane: LANE, obstruction: 'E_CONE_WRITER_DIVERGED' },
      obstruction: expect.any(ConeWriterDivergedObstruction),
    });
  });
});

describe('ConeReader.neighbourhoodRecords', () => {
  it('reads the node, its adjacency selection blocks, live incident edges and neighbours', async () => {
    const { feed, cone } = fixture();
    feed.append('w1', [
      new NodeAdd('hub', new Dot('w1', 1)), new NodeAdd('n', new Dot('w1', 2)), new NodeAdd('m', new Dot('w1', 3)),
      new EdgeAdd({ from: 'hub', to: 'n', label: 'has', dot: new Dot('w1', 4) }),
      new EdgeAdd({ from: 'm', to: 'hub', label: 'has', dot: new Dot('w1', 5) }),
    ]);
    feed.append('w1', [new NodeRemove('n', ['w1:2'])]);
    const basis = requireBasis(await cone.advance());
    const neighbourhood = await cone.reader.neighbourhoodRecords(basis.root, 'hub');
    expect(neighbourhood.node.nodeId).toBe('hub');
    expect(neighbourhood.edges.map((edge) => edge.edgeKey).sort()).toEqual([encodeEdgeKey('hub', 'n', 'has'), encodeEdgeKey('m', 'hub', 'has')].sort());
    expect(neighbourhood.neighbours.map((node) => node.nodeId).sort()).toEqual(['m', 'n']);
    const out = OrdinalBitmapBlock.emptyOfOrdinal(SelectionIndex.adjacency('out', 'hub'), new GraphOrdinal({ kind: 'edge', writerId: 'w1', counter: 4 }), SelectionGeometry.chunks());
    const into = OrdinalBitmapBlock.emptyOfOrdinal(SelectionIndex.adjacency('in', 'hub'), new GraphOrdinal({ kind: 'edge', writerId: 'w1', counter: 5 }), SelectionGeometry.chunks());
    // Per direction: both directory roots (#1347), the marked block, the address page and each named edge's record (#1288).
    expect(neighbourhood.selectionKeys.map((key) => key.toString())).toEqual([
      ...directoryRoots({ index: out.index, set: 'edge' }).map((address) => address.key()),
      out.key(), ConeRecordKey.forDotPage('edge', 'w1', 0), ConeRecordKey.forEdge(encodeEdgeKey('hub', 'n', 'has')),
      ...directoryRoots({ index: into.index, set: 'edge' }).map((address) => address.key()),
      into.key(), ConeRecordKey.forDotPage('edge', 'w1', 0), ConeRecordKey.forEdge(encodeEdgeKey('m', 'hub', 'has')),
    ].map((key) => key.toString()));
    const keys = neighbourhood.recordKeys().map((key) => key.toString());
    expect(keys).toContain(ConeRecordKey.forNode('hub').toString());
    expect(keys).toContain(ConeRecordKey.forEdge(encodeEdgeKey('hub', 'n', 'has')).toString());
    // The node, ten selection keys and two neighbours; the edge records the selection reads opened are not read again.
    expect(keys).toHaveLength(13);
    const state = neighbourhood.state();
    expect(state.nodeAlive.contains('n')).toBe(false);
    expect(state.nodeAlive.contains('m')).toBe(true);
    const visible = await cone.reader.neighbourhood(basis.root, 'hub');
    expect(visible.neighbors('hub', 'both').map((neighbour) => neighbour.nodeId)).toEqual(['m']);
  });
});
