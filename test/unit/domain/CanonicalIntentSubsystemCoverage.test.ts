import { describe, expect, it } from 'vitest';
import Intent from '../../../src/domain/api/Intent.ts';
import IntentSequence from '../../../src/domain/api/IntentSequence.ts';
import { applyIntentToPatch, intentFromOperation } from '../../../src/domain/api/IntentRuntime.ts';
import { applyIntentSequenceToPatch } from '../../../src/domain/api/IntentSequenceRuntime.ts';
import { inspectPublishedIntentSequence } from '../../../src/domain/api/PublishedIntentSequence.ts';
import { operationalWriteFailure } from '../../../src/domain/api/WriteRuntime.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import VersionVector from '../../../src/domain/crdt/VersionVector.ts';
import PatchError from '../../../src/domain/errors/PatchError.ts';
import WarpError from '../../../src/domain/errors/WarpError.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import ObservedWriteFrontier from '../../../src/domain/types/ObservedWriteFrontier.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import PropertyClear from '../../../src/domain/types/ops/PropertyClear.ts';
import { EventId } from '../../../src/domain/utils/EventId.ts';
import WarpState from '../../../src/domain/services/state/WarpState.ts';
import { OP_STRATEGIES } from '../../../src/domain/services/OpStrategies.ts';
import { createPatchDiffAccumulator } from '../../../src/domain/types/PatchDiff.ts';
import TrieGeometry from '../../../src/domain/orset/trie/TrieGeometry.ts';
import StateSession from '../../../src/domain/orset/session/StateSession.ts';
import {
  applyWithDiffInSession,
  applyWithReceiptInSession,
  ReducerSessionFrame,
} from '../../../src/domain/services/JoinReducerSession.ts';
import ConeBasis from '../../../src/domain/services/cone/ConeBasis.ts';
import ConeElementEffect from '../../../src/domain/services/cone/ConeElementEffect.ts';
import ConeLifecycleEvent from '../../../src/domain/services/cone/ConeLifecycleEvent.ts';
import ConeLaneBasis from '../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeRecordError from '../../../src/domain/errors/ConeRecordError.ts';
import PatchBuilderCanonicalNodeRuntime from '../../../src/domain/services/PatchBuilderCanonicalNodeRuntime.ts';
import ConeWriteBasis from '../../../src/domain/services/cone/ConeWriteBasis.ts';
import ConeWriteTargets from '../../../src/domain/services/cone/ConeWriteTargets.ts';
import ConeWriteRaces from '../../../src/domain/services/cone/ConeWriteRaces.ts';
import ConflictEffectPayload from '../../../src/domain/services/strand/ConflictEffectPayload.ts';
import PatchCollector, { type CheckpointData, type PatchWithSha } from '../../../src/domain/capabilities/PatchCollector.ts';
import MaterializationCoordinate from '../../../src/domain/materialization/MaterializationCoordinate.ts';
import { replayTargetedNodeProperties } from '../../../src/domain/services/controllers/TargetedNodePropertyReplay.ts';
import PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import ProvenancePayload from '../../../src/domain/services/provenance/ProvenancePayload.ts';
import { createBTR, replayBTR } from '../../../src/application/provenance/BtrOperations.ts';
import BtrCodecAdapter from '../../../src/infrastructure/adapters/BtrCodecAdapter.ts';
import NodeCryptoAdapter from '../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import defaultCodec from '../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryConeRecordStore from '../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../helpers/MemoryConeFeed.ts';
import { InMemoryTrieStore } from '../../helpers/trieHelpers.ts';
import { createPatchBuilder, createPatchBuilderMockPersistence, RecordingPatchJournal } from './services/PatchBuilderTestHarness.ts';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

function makeBuilder(state: WarpState | null) {
  const persistence = createPatchBuilderMockPersistence();
  return createPatchBuilder({
    persistence,
    patchJournal: new RecordingPatchJournal(persistence),
    graphName: 'tasks',
    writerId: 'alice',
    lamport: 2,
    versionVector: VersionVector.from({ alice: 3 }),
    getCurrentState: () => state,
  });
}

class MemoryPatchCollector extends PatchCollector {
  readonly #entries: readonly PatchWithSha[];
  constructor(entries: readonly PatchWithSha[]) {
    super();
    this.#entries = entries;
  }
  override discoverWriters(): Promise<string[]> { return Promise.resolve(['alice']); }
  override loadWriterPatches(): Promise<PatchWithSha[]> { return Promise.resolve([...this.#entries]); }
  override loadCheckpoint(): Promise<CheckpointData | null> { return Promise.resolve(null); }
  override loadPatchesSince(): Promise<PatchWithSha[]> { return Promise.resolve([]); }
  override loadPatchChain(): Promise<PatchWithSha[]> { return Promise.resolve([...this.#entries]); }
  override getFrontier(): Promise<Map<string, string>> { return Promise.resolve(new Map([['alice', SHA_B]])); }
}

describe('Unit coverage across #1451 touched subsystems', () => {
  it('lowers and inspects every canonical intent kind, PropertyClear hydration, and publication error paths', () => {
    const state = WarpState.empty();
    const e1 = new EventId(1, 'alice', SHA_A, 0);
    new NodeAdd('existing', new Dot('alice', 1)).mutate(state, e1);
    new NodeAdd('target', new Dot('alice', 2)).mutate(state, e1);
    new EdgeAdd({ from: 'existing', to: 'target', label: 'rel', dot: new Dot('alice', 3) }).mutate(state, e1);
    new NodePropSet('existing', 'old', 'v').mutate(state, e1);

    const builder = makeBuilder(state);
    const seq = IntentSequence.from([
      Intent.createNode('fresh', { title: 'Fresh' }),
      Intent.putNode('existing', { keep: 1 }),
      Intent.patchNode('existing', { keep: 2, drop: Intent.unset() }),
      Intent.link('fresh', 'links', 'target'),
      Intent.unlink('existing', 'rel', 'target'),
      Intent.removeNode('target'),
    ]);
    const spans = applyIntentSequenceToPatch(seq, builder);
    const built = builder.build();
    expect(inspectPublishedIntentSequence(seq, built, spans)).toEqual([]);

    const putOnlySeq = IntentSequence.from(Intent.putNode('existing', { keep: 1 }));
    const putOnlyBuilder = makeBuilder(state);
    applyIntentToPatch(Intent.putNode('existing', { keep: 1 }), putOnlyBuilder);
    expect(inspectPublishedIntentSequence(putOnlySeq, putOnlyBuilder.build())).toEqual([]);

    // Spanless fallback stops before a lower-sorted PropertyClear belonging to the following patchNode
    expect(inspectPublishedIntentSequence(
      IntentSequence.from([Intent.putNode('a', { x: 1 }), Intent.patchNode('a', { a: Intent.unset() })]),
      new Patch({
        schema: 2, writer: 'alice', lamport: 1, context: {},
        ops: [
          new NodeAdd('a', new Dot('alice', 1)),
          new NodePropSet('a', 'x', 1),
          new PropertyClear('a', 'k'),
          new PropertyClear('a', 'a'),
        ],
      }),
    )).toEqual([]);

    const recovered = intentFromOperation(new PropertyClear('n', 'k'));
    expect(recovered.descriptor).toEqual(Intent.patchNode('n', { k: Intent.unset() }).descriptor);

    expect(() => inspectPublishedIntentSequence(seq, built, [])).toThrow(WarpError);
    expect(() => inspectPublishedIntentSequence(
      IntentSequence.from(Intent.createNode('a')),
      new Patch({ schema: 2, writer: 'alice', lamport: 1, context: {}, ops: [new NodeAdd('wrong', new Dot('alice', 1))] }),
    )).toThrow(WarpError);
    expect(() => inspectPublishedIntentSequence(
      IntentSequence.from(Intent.putNode('a', { x: 1 })),
      new Patch({ schema: 2, writer: 'alice', lamport: 1, context: {}, ops: [new NodeAdd('wrong', new Dot('alice', 1))] }),
    )).toThrow(WarpError);
    expect(() => inspectPublishedIntentSequence(
      IntentSequence.from(Intent.putNode('a', { x: 1 })),
      new Patch({
        schema: 2, writer: 'alice', lamport: 1, context: {},
        ops: [
          new NodeAdd('a', new Dot('alice', 1)),
          new NodePropSet('a', 'x', 1),
          new PropertyClear('a', 'z'),
          new PropertyClear('a', 'a'),
        ],
      }),
      [{ start: 0, end: 4 }],
    )).toThrow(WarpError);
    expect(() => inspectPublishedIntentSequence(
      IntentSequence.from(Intent.putNode('a', { x: 1 })),
      new Patch({
        schema: 2, writer: 'alice', lamport: 1, context: {},
        ops: [new NodeAdd('a', new Dot('alice', 1)), new NodePropSet('a', 'x', 1), new NodeAdd('extra', new Dot('alice', 2))],
      }),
      [{ start: 0, end: 3 }],
    )).toThrow(WarpError);
    expect(() => inspectPublishedIntentSequence(
      IntentSequence.from(Intent.patchNode('a', { x: Intent.unset() })),
      new Patch({ schema: 2, writer: 'alice', lamport: 1, context: {}, ops: [new PropertyClear('a', 'wrong')] }),
    )).toThrow(WarpError);
    expect(() => inspectPublishedIntentSequence(
      IntentSequence.from(Intent.link('a', 'rel', 'b')),
      new Patch({ schema: 2, writer: 'alice', lamport: 1, context: {}, ops: [new EdgeRemove({ from: 'a', to: 'b', label: 'rel', observedDots: [] })] }),
    )).toThrow(WarpError);
    expect(() => inspectPublishedIntentSequence(
      IntentSequence.from(Intent.unlink('a', 'rel', 'b')),
      new Patch({ schema: 2, writer: 'alice', lamport: 1, context: {}, ops: [new EdgeAdd({ from: 'a', to: 'b', label: 'rel', dot: new Dot('alice', 1) })] }),
    )).toThrow(WarpError);
    expect(() => inspectPublishedIntentSequence(
      IntentSequence.from(Intent.createNode('a')),
      new Patch({ schema: 2, writer: 'alice', lamport: 1, context: {}, ops: [new NodeAdd('a', new Dot('alice', 1))] }),
      [{ start: 1, end: 1 }],
    )).toThrow(WarpError);
    expect(() => inspectPublishedIntentSequence(
      IntentSequence.from(Intent.createNode('a')),
      new Patch({ schema: 2, writer: 'alice', lamport: 1, context: {}, ops: [new NodeAdd('a', new Dot('alice', 1)), new NodeAdd('b', new Dot('alice', 2))] }),
      [{ start: 0, end: 2 }],
    )).toThrow(WarpError);
  });

  it('covers WriteRuntime operationalWriteFailure, PatchBuilderCanonicalNodeRuntime errors, and OpStrategies', () => {
    const alreadyExists = operationalWriteFailure(new PatchError('exists', { code: 'E_PATCH_NODE_ALREADY_EXISTS' }));
    expect(alreadyExists?.reason.code).toBe('git-warp.write.node-already-exists');
    const emptyPatch = operationalWriteFailure(new PatchError('empty', { code: 'E_PATCH_EMPTY' }));
    expect(emptyPatch?.reason.code).toBe('git-warp.write.empty-patch');

    const state = WarpState.empty();
    const e1 = new EventId(1, 'alice', SHA_A, 0);
    new NodeAdd('live', new Dot('alice', 1)).mutate(state, e1);
    const snapshotBuilder = makeBuilder(state);
    expect(() => snapshotBuilder.createNode('live')).toThrow(expect.objectContaining({ code: 'E_PATCH_NODE_ALREADY_EXISTS' }));
    expect(() => snapshotBuilder.patchNode('absent', { a: 1 })).toThrow(expect.objectContaining({ code: 'E_PATCH_ENTITY_NOT_FOUND' }));

    const basislessBuilder = makeBuilder(null);
    basislessBuilder.createNode('no-props');
    basislessBuilder.putNode('brand-new', { a: 1 });
    expect(() => basislessBuilder.patchNode('still-missing', { a: 1 })).toThrow(expect.objectContaining({ code: 'E_PATCH_ENTITY_NOT_FOUND' }));

    const strategy = OP_STRATEGIES.get('PropertyClear');
    if (strategy === undefined) { throw new Error('missing PropertyClear strategy'); }
    const s = state.clone();
    const diff = createPatchDiffAccumulator();
    const op = new PropertyClear('live', 'k');
    strategy.validate(op);
    const before = strategy.snapshot(s, op);
    expect(strategy.outcome(s, op, e1).result).toBe('applied');
    strategy.mutate(s, op, e1);
    strategy.accumulate(diff, s, op, before);
    expect(() => strategy.validate(new NodeAdd('x', new Dot('alice', 9)))).toThrow(PatchError);
  });

  it('covers JoinReducerSession, TargetedNodePropertyReplay, ConflictEffectPayload, and BtrCodecAdapter with PropertyClear', async () => {
    const p1 = new Patch({
      schema: 2, writer: 'alice', lamport: 1, context: {},
      ops: [new NodeAdd('n', new Dot('alice', 1)), new NodePropSet('n', 'k', 'v1')],
    });
    const p2 = new Patch({
      schema: 2, writer: 'alice', lamport: 2, context: { alice: 1 },
      ops: [new PropertyClear('n', 'k')],
    });

    const session1 = await StateSession.open({
      nodeAliveRootOid: null, edgeAliveRootOid: null, store: new InMemoryTrieStore(),
      codec: defaultCodec, geometry: TrieGeometry.default16way(),
    });
    const frame1 = new ReducerSessionFrame({
      session: session1, prop: new Map(), observedFrontier: VersionVector.empty(), edgeBirthEvent: new Map(),
    });
    await applyWithReceiptInSession(frame1, p1, SHA_A);
    const receipt = await applyWithReceiptInSession(frame1, p2, SHA_B);
    expect(receipt.ops[0]?.op).toBe('PropertyClear');

    const session2 = await StateSession.open({
      nodeAliveRootOid: null, edgeAliveRootOid: null, store: new InMemoryTrieStore(),
      codec: defaultCodec, geometry: TrieGeometry.default16way(),
    });
    const frame2 = new ReducerSessionFrame({
      session: session2, prop: new Map(), observedFrontier: VersionVector.empty(), edgeBirthEvent: new Map(),
    });
    await applyWithDiffInSession(frame2, p1, SHA_A);
    const diff = await applyWithDiffInSession(frame2, p2, SHA_B);
    expect(diff.propsChanged).toHaveLength(1);

    const collector = new MemoryPatchCollector([
      { patch: p1, sha: SHA_A },
      { patch: p2, sha: SHA_B },
    ]);
    const coord = new MaterializationCoordinate({ frontier: new Map([['alice', SHA_B]]), ceiling: null });
    const replayed = await replayTargetedNodeProperties({ coordinate: coord, nodeId: 'n', patches: collector });
    expect(replayed).toEqual({});

    const clearPayload = ConflictEffectPayload.forOp(new PropertyClear('n', 'k'), 'PropertyClear');
    expect(clearPayload).toBeInstanceOf(ConflictEffectPayload);

    const btrCodec = new BtrCodecAdapter();
    const crypto = new NodeCryptoAdapter();
    const base = WarpState.empty();
    const e1 = new EventId(1, 'alice', SHA_A, 0);
    new NodeAdd('n', new Dot('alice', 1)).mutate(base, e1);
    new NodePropSet('n', 'k', 'v1').mutate(base, e1);
    const payload = new ProvenancePayload([new PatchEntry({ sha: SHA_B, patch: p2 })]);
    const btr = await createBTR(base, payload, {
      key: 'secret', crypto, timestamp: '2026-12-13T00:00:00.000Z', btrCodec, stateCodec: defaultCodec,
    });
    const { h_out } = await replayBTR(btr, { crypto, stateCodec: defaultCodec });
    expect(h_out).toBe(btr.h_out);
  });

  it('covers ConeConcurrency, ConeConcurrencyFold, ConeConcurrentSet, ConeElementEffect, ConeWriteBasis, and ConeWriteRaces with PropertyClear', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed('tasks');
    feed.append('alice', [
      new NodeAdd('n', new Dot('alice', 1)),
      new NodePropSet('n', 'aliveKey', 'v'),
      new NodePropSet('n', 'clearedKey', 'old'),
    ]);
    feed.append('bob', [
      new NodePropSet('n', 'clearedKey', 'concurrent-bob'),
    ]);
    feed.append('alice', [
      new PropertyClear('n', 'clearedKey'),
    ]);

    const cone = ConeLaneBasis.ofLane({ store, feed, lane: 'tasks' });
    const advanced = await cone.advance();
    if (!(advanced instanceof ConeBasis)) { throw new Error('expected ConeBasis'); }

    const writeBasis = await ConeWriteBasis.capture({
      reader: cone.reader,
      basis: advanced,
      targets: new ConeWriteTargets({ nodes: ['n', 'absent'], edges: [], registerNodes: ['n'] }),
      policy: 'warn',
    });
    expect(writeBasis.visibleNodeKeys('n')).toEqual(['aliveKey']);
    expect(writeBasis.visibleNodeKeys('absent')).toEqual([]);

    const races = ConeWriteRaces.of({
      writer: 'carol',
      lamport: 5,
      observation: new ObservedWriteFrontier('tasks', []),
      ops: [new NodePropSet('n', 'aliveKey', 'next'), new PropertyClear('n', 'clearedKey')],
      owners: writeBasis.registerOwners,
    });
    expect(races.plurality).toBeDefined();

    // Exercise PatchBuilderCanonicalNodeRuntime.#isNodeAlive & #baselineVisibleKeys against ConeWriteBasis (state === null)
    const basisSet: string[] = [];
    const basisCleared: string[] = [];
    const runtime = new PatchBuilderCanonicalNodeRuntime({
      getSnapshotState: () => null,
      getWriteBasis: () => writeBasis,
      ops: [],
      nodesAdded: new Set(),
      nodesRemoved: new Set(),
      observedOperands: new Set(),
      writes: new Set(),
      addNode: () => {},
      setProperty: (_node, key) => { basisSet.push(key); },
      clearProperty: (_node, key) => { basisCleared.push(key); },
    });
    runtime.patchNode('n', { aliveKey: 'updated-via-basis' });
    runtime.putNode('n', { replacement: 1 });
    expect(basisSet).toEqual(['aliveKey', 'replacement']);
    expect(basisCleared).toEqual(['aliveKey']);

    const lifecycle = new ConeLifecycleEvent({ event: new EventId(1, 'alice', SHA_A, 0), role: 'edit', causal: true });
    // @ts-expect-error Exercise runtime guard for non-Set clears argument
    expect(() => new ConeElementEffect(lifecycle, new Map(), [])).toThrow(ConeRecordError);
  });
});
