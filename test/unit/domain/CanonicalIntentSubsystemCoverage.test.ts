import { describe, expect, it } from 'vitest';
import TombstonedDotLimits from '../../../src/domain/artifacts/TombstonedDotLimits.ts';
import Intent from '../../../src/domain/api/Intent.ts';
import IntentSequence from '../../../src/domain/api/IntentSequence.ts';
import { applyIntentToPatch, intentFromOperation } from '../../../src/domain/api/IntentRuntime.ts';
import { applyIntentSequenceToPatch } from '../../../src/domain/api/IntentSequenceRuntime.ts';
import { inspectPublishedIntentSequence } from '../../../src/domain/api/PublishedIntentSequence.ts';
import { operationalWriteFailure } from '../../../src/domain/api/WriteRuntime.ts';
import Timeline from '../../../src/domain/api/Timeline.ts';
import { CANONICAL_INTENT_SCHEMA } from '../../../src/domain/api/UnsetMarker.ts';
import { isPropValue } from '../../../src/domain/types/PropValue.ts';
import InlineBinaryBudget from '../../../src/domain/types/InlineBinaryBudget.ts';
import EdgePropSet from '../../../src/domain/types/ops/EdgePropSet.ts';
import { accumulatePropDiff, snapshotNodeProp, snapshotProp } from '../../../src/domain/types/ops/propHelpers.ts';
import { encodePropKey } from '../../../src/domain/services/KeyCodec.ts';
import ConeConcurrency from '../../../src/domain/services/cone/ConeConcurrency.ts';
import ConeConcurrentValue from '../../../src/domain/services/cone/ConeConcurrentValue.ts';
import ConeObservation from '../../../src/domain/services/cone/ConeObservation.ts';
import CheckpointTailFactReducer from '../../../src/domain/services/optic/CheckpointTailFactReducer.ts';
import ConflictOpAnchor from '../../../src/domain/services/strand/ConflictOpAnchor.ts';
import ConflictTargetResolver from '../../../src/domain/services/strand/ConflictTargetResolver.ts';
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

  it('covers remaining touched branches across ConeConcurrency, Conflict, PropValue, Timeline, IntentSequence, CheckpointTail, and propHelpers', async () => {
    // 1. ConeConcurrency.withRegisterClear: both observed retirement (retaining observed clocks) and empty-observation deletion (line 94)
    const obsZero = ConeObservation.ofWrite(new ObservedWriteFrontier('tasks', []), 'alice', 0);
    const afterEmptyClear = ConeConcurrency.empty().withRegisterClear('tmp', obsZero);
    expect(afterEmptyClear.isEmpty()).toBe(true);

    const obs1 = ConeObservation.ofPatch(
      new PatchEntry({ sha: SHA_A, patch: new Patch({ schema: 2, writer: 'alice', lamport: 1, context: {}, ops: [] }) }),
      new Map(),
    );
    const obs2 = ConeObservation.ofPatch(
      new PatchEntry({ sha: SHA_B, patch: new Patch({ schema: 2, writer: 'alice', lamport: 2, context: {}, ops: [] }) }),
      new Map([['alice', 1]]),
    );
    const withWrite = ConeConcurrency.empty().withRegisterWrite(
      'tmp',
      new ConeConcurrentValue({ event: new EventId(1, 'alice', SHA_A, 0), value: 'v', causal: true }),
      obs1,
    );
    const afterObservedClear = withWrite.withRegisterClear('tmp', obs2);
    expect(afterObservedClear.register('tmp').members).toEqual([]);

    // 1b. InlineBinaryBudget rejects non-plain object tags (Map) and custom class instances
    // @ts-expect-error Exercise runtime non-plain-tag rejection in InlineBinaryBudget
    expect(() => InlineBinaryBudget.copy(new Map())).toThrow(expect.objectContaining({ code: 'E_INLINE_PROPERTY_VALUE' }));
    class CustomBox { readonly value = 1; }
    // @ts-expect-error Exercise runtime custom-prototype rejection in InlineBinaryBudget
    expect(() => InlineBinaryBudget.copy(new CustomBox())).toThrow(expect.objectContaining({ code: 'E_INLINE_PROPERTY_VALUE' }));

    // 2. ConflictEffectPayload + ConflictTargetResolver anchor & edge/fallback branches
    const setAnchor = ConflictOpAnchor.from(new NodePropSet('n', 'k', 'v'));
    const clearAnchor = ConflictOpAnchor.from(new PropertyClear('n', 'k'));
    expect(ConflictEffectPayload.forOp(setAnchor, 'NodePropSet')).toBeInstanceOf(ConflictEffectPayload);
    expect(ConflictEffectPayload.forOp(new EdgePropSet({ from: 'a', to: 'b', label: 'rel', key: 'k', value: 'v' }), 'EdgePropSet'))
      .toBeInstanceOf(ConflictEffectPayload);
    expect(ConflictEffectPayload.forOp(new NodeAdd('n', new Dot('alice', 1)), 'NodePropSet')).toBeNull();
    expect(ConflictTargetResolver.resolve(new PropertyClear('n', 'k'), 'n\0k')).not.toBeNull();
    if (clearAnchor !== null) {
      expect(ConflictTargetResolver.resolve(clearAnchor, 'n\0k')).not.toBeNull();
    }

    // 3. PropValue non-plain object tag (Map) and typed-array view (Int8Array)
    expect(isPropValue(new Map())).toBe(false);
    expect(isPropValue(new Int8Array([1]))).toBe(false);

    // 4. Intent & IntentSequence non-object / null / undefined / array guards
    // @ts-expect-error Exercise runtime null guard on Intent.from
    expect(() => Intent.from(null)).toThrow(expect.objectContaining({ code: 'E_INTENT_DESCRIPTOR' }));
    // @ts-expect-error Exercise runtime undefined guard on Intent.from
    expect(() => Intent.from(undefined)).toThrow(expect.objectContaining({ code: 'E_INTENT_DESCRIPTOR' }));
    // @ts-expect-error Exercise runtime primitive guard on Intent.from
    expect(() => Intent.from('bad')).toThrow(expect.objectContaining({ code: 'E_INTENT_DESCRIPTOR' }));
    // @ts-expect-error Exercise runtime array guard on Intent.from
    expect(() => Intent.from([])).toThrow(expect.objectContaining({ code: 'E_INTENT_DESCRIPTOR' }));
    // @ts-expect-error Exercise runtime null guard on IntentSequence.from
    expect(() => IntentSequence.from(null)).toThrow(expect.objectContaining({ code: 'E_INTENT_SEQUENCE_INPUT' }));
    // @ts-expect-error Exercise runtime primitive guard on IntentSequence.from
    expect(() => IntentSequence.from('bad')).toThrow(expect.objectContaining({ code: 'E_INTENT_SEQUENCE_INPUT' }));
    // @ts-expect-error Exercise runtime undefined member guard on IntentSequence.from
    expect(() => IntentSequence.from([Intent.createNode('a'), undefined])).toThrow(expect.objectContaining({ code: 'E_INTENT_SEQUENCE_MEMBER' }));

    // 4b. Legacy Intent.removeNode({ subject }) lowering alongside canonical Intent.removeNode(id)
    const legacyState = WarpState.empty();
    new NodeAdd('legacy:n', new Dot('alice', 1)).mutate(legacyState, new EventId(1, 'alice', SHA_A, 0));
    const legacyBuilder = makeBuilder(legacyState);
    applyIntentToPatch(Intent.removeNode({ subject: 'legacy:n' }), legacyBuilder);
    expect(legacyBuilder.build().ops).toHaveLength(1);

    // 5. Timeline.write input guard across Intent, canonical plain object, array, and invalid object
    const timeline = new Timeline({ name: 'main', writer: 'alice' });
    await expect(timeline.write(Intent.createNode('a'))).rejects.toMatchObject({ code: 'E_TIMELINE_RUNTIME_UNAVAILABLE' });
    await expect(timeline.write({ schema: CANONICAL_INTENT_SCHEMA, kind: 'node.create', id: 'a' }))
      .rejects.toMatchObject({ code: 'E_TIMELINE_RUNTIME_UNAVAILABLE' });
    await expect(timeline.write([Intent.createNode('a')])).rejects.toMatchObject({ code: 'E_TIMELINE_RUNTIME_UNAVAILABLE' });
    await expect(timeline.write({ kind: 'node.add', subject: 'a' })).rejects.toMatchObject({ code: 'E_TIMELINE_WRITE_INTENT' });

    // 6. PatchBuilderCanonicalNodeRuntime.#latestBatchLifecycle removed-only branch (added=false, removed=true)
    const liveState = WarpState.empty();
    const e1 = new EventId(1, 'alice', SHA_A, 0);
    new NodeAdd('live', new Dot('alice', 1)).mutate(liveState, e1);
    const removeOnlyBuilder = makeBuilder(liveState);
    removeOnlyBuilder.removeNode('live');
    expect(() => removeOnlyBuilder.patchNode('live', { a: 1 })).toThrow(expect.objectContaining({ code: 'E_PATCH_ENTITY_NOT_FOUND' }));

    // 7. CheckpointTailFactReducer tail PropertyClear beating a checkpoint value
    const reducer = new CheckpointTailFactReducer({ graphName: 'tasks' });
    const tailClear = [{
      sha: SHA_B,
      patch: new Patch({ schema: 2, writer: 'alice', lamport: 5, context: {}, ops: [new PropertyClear('n', 'k')] }),
    }];
    expect(reducer.reduceProperty({
      baseValue: 'before',
      checkpointLifecycle: {
        kind: 'witnessed',
        lifecycle: { nodeBirthEvent: new Map([['n', e1]]) },
        baseRegisterEvent: e1,
        baseRegisterCleared: false,
        baseAlive: true,
        floatingTombstones: new Set(), tombstonedDotLimits: TombstonedDotLimits.of([]), liveDots: null,
      },
      tailEntries: tailClear,
      nodeId: 'n',
      propertyKey: 'k',
    })).toBeUndefined();

    // 8. propHelpers snapshotProp / snapshotNodeProp / accumulatePropDiff on absent, live, and cleared registers
    const clearedState = WarpState.empty();
    new NodeAdd('n', new Dot('alice', 1)).mutate(clearedState, e1);
    const encoded = encodePropKey('n', 'k');
    expect(snapshotProp(clearedState, encoded).prevPropValue).toBeUndefined();
    new NodePropSet('n', 'k', 'live-val').mutate(clearedState, e1);
    expect(snapshotProp(clearedState, encoded).prevPropValue).toBe('live-val');
    new PropertyClear('n', 'k').mutate(clearedState, new EventId(2, 'alice', SHA_B, 0));
    expect(snapshotProp(clearedState, encoded).prevPropValue).toBeUndefined();
    expect(snapshotNodeProp(clearedState, 'n', encoded).prevPropValue).toBeUndefined();
    const diffAcc = createPatchDiffAccumulator();
    accumulatePropDiff(diffAcc, clearedState, 'n', 'k', { prevPropValue: 'old', propKey: encoded });
    expect(diffAcc.propsChanged).toEqual([{ nodeId: 'n', key: 'k', value: undefined, prevValue: 'old' }]);
  });
});
