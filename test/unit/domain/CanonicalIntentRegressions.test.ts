import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import TombstonedDotLimits from '../../../src/domain/artifacts/TombstonedDotLimits.ts';
import Intent from '../../../src/domain/api/Intent.ts';
import IntentSequence from '../../../src/domain/api/IntentSequence.ts';
import { applyIntentSequenceToPatch } from '../../../src/domain/api/IntentSequenceRuntime.ts';
import { inspectPublishedIntentSequence } from '../../../src/domain/api/PublishedIntentSequence.ts';
import { normalizeCanonicalDescriptor } from '../../../src/domain/api/CanonicalIntentDescriptor.ts';
import { CANONICAL_INTENT_SCHEMA, isUnsetMarker } from '../../../src/domain/api/UnsetMarker.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import VersionVector from '../../../src/domain/crdt/VersionVector.ts';
import { NodeLifecycleRecord } from '../../../src/domain/artifacts/NodeLifecycleRecord.ts';
import { NodeLifecycleShard } from '../../../src/domain/artifacts/NodeLifecycleShard.ts';
import CrdtError from '../../../src/domain/errors/CrdtError.ts';
import QueryError from '../../../src/domain/errors/QueryError.ts';
import WarpError from '../../../src/domain/errors/WarpError.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import PropertyClear from '../../../src/domain/types/ops/PropertyClear.ts';
import Patch from '../../../src/domain/types/Patch.ts';
import type CodecValue from '../../../src/domain/types/codec/CodecValue.ts';
import { EventId } from '../../../src/domain/utils/EventId.ts';
import WarpState from '../../../src/domain/services/state/WarpState.ts';
import { findAttachedData } from '../../../src/domain/services/PatchBuilderValidation.ts';
import NodeLifecycleIndexBuilder from '../../../src/domain/services/index/NodeLifecycleIndexBuilder.ts';
import { decodeNodeLifecycleShard, nodeLifecycleShardPath } from '../../../src/domain/services/index/NodeLifecycleShardReader.ts';
import { nodeLifecycleShardPayload } from '../../../src/infrastructure/adapters/NodeLifecycleShardPayload.ts';
import CheckpointTailFactReducer from '../../../src/domain/services/optic/CheckpointTailFactReducer.ts';
import { readCheckpointNodeProperty } from '../../../src/domain/services/optic/CheckpointNodePropertyWitness.ts';
import CheckpointShardFactReader from '../../../src/domain/services/optic/CheckpointShardFactReader.ts';
import CheckpointTailOpticSource from '../../../src/domain/services/optic/CheckpointTailOpticSource.ts';
import InMemoryCheckpointStore from '../../helpers/InMemoryCheckpointStore.ts';
import MockIndexStorage from '../../helpers/MockIndexStorage.ts';
import CheckpointBasisManifest, {
  CheckpointBasisChunking,
  CheckpointBasisCompleteness,
  CheckpointBasisShardGeometry,
  CheckpointBasisShardRootMap,
  CheckpointBasisSupportPosture,
} from '../../../src/domain/services/optic/CheckpointBasisManifest.ts';
import type { CheckpointTailIndexBasis } from '../../../src/domain/services/optic/CheckpointTailBasisLoader.ts';
import { CURRENT_CHECKPOINT_SCHEMA } from '../../../src/domain/services/state/checkpointHelpers.ts';
import { TemporalQuery } from '../../../src/domain/services/TemporalQuery.ts';
import { deserializeFullState } from '../../../src/domain/services/state/CheckpointSerializer.ts';
import CborFullStateLifecycleDecoder from '../../../src/infrastructure/adapters/CborFullStateLifecycleDecoder.ts';
import { decodeCanonicalWarpFullState } from '../../../src/infrastructure/adapters/WarpStateCborCodec.ts';
import { CborCodec } from '../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryGraphAdapter from '../../helpers/InMemoryGraphAdapter.ts';
import { openMemoryWarpApp } from '../../helpers/MemoryRuntimeHost.ts';
import { createPatchBuilder, createPatchBuilderMockPersistence } from './services/PatchBuilderTestHarness.ts';

const SHA_1 = '1'.repeat(40);
const SHA_2 = '2'.repeat(40);
const SHA_3 = '3'.repeat(40);

function makeBuilder(state: WarpState, onDeleteWithData?: 'reject' | 'cascade' | 'warn') {
  return createPatchBuilder({
    persistence: createPatchBuilderMockPersistence(),
    graphName: 'tasks',
    writerId: 'alice',
    lamport: 5,
    versionVector: VersionVector.from({ alice: 1 }),
    getCurrentState: () => state,
    ...(onDeleteWithData === undefined ? {} : { onDeleteWithData }),
  });
}

function makeRootMap(
  family: 'node-liveness' | 'node-property' | 'outgoing-adjacency' | 'incoming-adjacency' | 'edge-fact',
  path: string,
): CheckpointBasisShardRootMap {
  return new CheckpointBasisShardRootMap({ family, roots: new Map([[path, SHA_1]]) });
}

function makeEmptyBasis(): CheckpointTailIndexBasis {
  const manifest = new CheckpointBasisManifest({
    graphName: 'tasks',
    checkpointSha: SHA_1,
    schema: CURRENT_CHECKPOINT_SCHEMA,
    frontier: new Map([['alice', SHA_1]]),
    appliedVersionVector: new Map([['alice', 1]]),
    basisIdentity: 'basis:1451',
    semanticReadingIdentity: 'reading:1451',
    livenessRoots: makeRootMap('node-liveness', 'meta_00.cbor'),
    propertyRoots: makeRootMap('node-property', 'props_00.cbor'),
    outgoingAdjacencyRoots: makeRootMap('outgoing-adjacency', 'fwd_00.cbor'),
    incomingAdjacencyRoots: makeRootMap('incoming-adjacency', 'rev_00.cbor'),
    edgeFactRoots: makeRootMap('edge-fact', 'edge_00.cbor'),
    provenancePosture: CheckpointBasisSupportPosture.unavailable('none'),
    contentAnchorPosture: CheckpointBasisSupportPosture.unavailable('none'),
    shardGeometry: new CheckpointBasisShardGeometry({
      layoutFamily: 'checkpoint-basis-shards',
      payloadLayout: 'basis-facts-v1',
      shardKeyStrategy: 'hex-prefix-2',
      shardCount: 5,
    }),
    chunking: new CheckpointBasisChunking({ maxFactsPerShard: 128, chunkCount: 1 }),
    completeness: CheckpointBasisCompleteness.complete(),
  });
  return {
    checkpointSha: SHA_1,
    schema: CURRENT_CHECKPOINT_SCHEMA,
    frontier: new Map([['alice', SHA_1]]),
    manifest,
    indexHandles: {},
    propHandles: {},
    indexRoot: null,
    propertyRoot: null,
    indexReferences: {},
    propReferences: {},
  };
}

class StubOpticSource extends CheckpointTailOpticSource {
  readonly graphName = 'tasks';
  readonly _codec = new CborCodec();
  readonly _checkpointStore = new InMemoryCheckpointStore();
  readonly _indexStore = new MockIndexStorage();
  discoverWriters(): Promise<string[]> { return Promise.resolve([]); }
  _readCheckpointSha(): Promise<string | null> { return Promise.resolve(null); }
  _loadPatchChainFromSha(): Promise<[]> { return Promise.resolve([]); }
  _loadWriterPatches(): Promise<[]> { return Promise.resolve([]); }
  _validatePatchAgainstCheckpoint(): Promise<void> { return Promise.resolve(); }
}

class StubShardFactReader extends CheckpointShardFactReader {
  readonly #baseValue: string | undefined;
  readonly #record: NodeLifecycleRecord | null;

  constructor(baseValue: string | undefined, record: NodeLifecycleRecord | null) {
    super({ source: new StubOpticSource() });
    this.#baseValue = baseValue;
    this.#record = record;
  }

  override async readProperty(): Promise<string | undefined> {
    return await Promise.resolve(this.#baseValue);
  }

  override propertyShardIdentities() {
    return Object.freeze([]);
  }

  override async readNodeLifecycle() {
    return await Promise.resolve({
      kind: 'witnessed' as const,
      record: this.#record,
      floatingTombstones: new Set<string>(), tombstonedDotLimits: TombstonedDotLimits.of([]), liveDots: null,
    });
  }

  override async readNodeAlive(): Promise<boolean> {
    return await Promise.resolve(true);
  }

  override nodeLivenessShardIdentities() {
    return Object.freeze([]);
  }

  override nodeLifecycleShardIdentities() {
    return Object.freeze([]);
  }
}

describe('Baker Street round 1 regressions (#1451, F-1..F-12)', () => {
  it('F-1: inspects [putNode, patchNode(unset)] using exact per-intent spans across key orderings', () => {
    const state = WarpState.empty();
    const e1 = new EventId(1, 'alice', SHA_1, 0);
    new NodeAdd('n', new Dot('alice', 1)).mutate(state, e1);
    new NodePropSet('n', 'k', 'drop-by-put').mutate(state, e1);
    new NodePropSet('n', 'a', 'drop-by-patch').mutate(state, e1);

    const builder1 = makeBuilder(state);
    const seq1 = IntentSequence.from([
      Intent.putNode('n', { a: 'temp', x: 1 }),
      Intent.patchNode('n', { a: Intent.unset() }),
    ]);
    const spans1 = applyIntentSequenceToPatch(seq1, builder1);
    expect(inspectPublishedIntentSequence(seq1, builder1.build(), spans1)).toEqual([]);

    const builder2 = makeBuilder(WarpState.empty());
    const seq2 = IntentSequence.from([
      Intent.putNode('m', { x: 1 }),
      Intent.patchNode('m', { z: Intent.unset() }),
    ]);
    const spans2 = applyIntentSequenceToPatch(seq2, builder2);
    expect(inspectPublishedIntentSequence(seq2, builder2.build(), spans2)).toEqual([]);
  });

  it('F-2: round-trips cleared registers in NodeLifecycleShard and resolves empty/older/newer tails cleanly', async () => {
    const cbor = new CborCodec();
    const eAdd = new EventId(1, 'alice', SHA_1, 0);
    const eClear = new EventId(3, 'alice', SHA_2, 0);
    const eSet = new EventId(2, 'alice', SHA_1, 1);

    const state = WarpState.empty();
    new NodeAdd('n', new Dot('alice', 1)).mutate(state, eAdd);
    new NodePropSet('n', 'kept', 'v').mutate(state, eSet);
    new PropertyClear('n', 'gone').mutate(state, eClear);

    const shards = [...NodeLifecycleIndexBuilder.fromState(state).yieldShards()];
    const shard = shards.find((item): item is NodeLifecycleShard => item instanceof NodeLifecycleShard);
    if (!(shard instanceof NodeLifecycleShard)) { throw new Error('missing NodeLifecycleShard'); }

    const payload = nodeLifecycleShardPayload(shard);
    const encodedEntry = payload.entries[0]?.[1][3] ?? [];
    expect(encodedEntry).toEqual([
      ['gone', [3, 'alice', SHA_2, 0], true],
      ['kept', [2, 'alice', SHA_1, 1]],
    ]);

    const path = nodeLifecycleShardPath('n');
    const decoded = decodeNodeLifecycleShard(cbor.decode<CodecValue>(cbor.encode(payload)), path);
    const record = decoded.get('n') ?? null;
    expect(record?.isRegisterCleared('gone')).toBe(true);
    expect(record?.isRegisterCleared('kept')).toBe(false);

    const reducer = new CheckpointTailFactReducer({ graphName: 'tasks' });
    const witnessed = {
      kind: 'witnessed' as const,
      lifecycle: { nodeBirthEvent: new Map([['n', eAdd]]) },
      baseRegisterEvent: eClear,
      baseRegisterCleared: true,
      baseAlive: true,
      floatingTombstones: new Set<string>(), tombstonedDotLimits: TombstonedDotLimits.of([]), liveDots: null,
    };

    expect(reducer.reduceProperty({
      baseValue: undefined, checkpointLifecycle: witnessed, tailEntries: [], nodeId: 'n', propertyKey: 'gone',
    })).toBeUndefined();

    const olderTail = [{
      sha: SHA_1,
      patch: new Patch({ schema: 2, writer: 'bob', lamport: 2, context: {}, ops: [new NodePropSet('n', 'gone', 'stale')] }),
    }];
    expect(reducer.reduceProperty({
      baseValue: undefined, checkpointLifecycle: witnessed, tailEntries: olderTail, nodeId: 'n', propertyKey: 'gone',
    })).toBeUndefined();

    const newerTail = [{
      sha: SHA_3,
      patch: new Patch({ schema: 2, writer: 'bob', lamport: 5, context: {}, ops: [new NodePropSet('n', 'gone', 'fresh')] }),
    }];
    expect(reducer.reduceProperty({
      baseValue: undefined, checkpointLifecycle: witnessed, tailEntries: newerTail, nodeId: 'n', propertyKey: 'gone',
    })).toBe('fresh');

    expect(() => reducer.reduceProperty({
      baseValue: undefined,
      checkpointLifecycle: { ...witnessed, baseRegisterCleared: false, baseAlive: false },
      tailEntries: [{ sha: SHA_3, patch: new Patch({ schema: 2, writer: 'bob', lamport: 5, context: {}, ops: [new NodeAdd('n', new Dot('bob', 1))] }) }],
      nodeId: 'n',
      propertyKey: 'gone',
    })).toThrow(QueryError);

    const basis = makeEmptyBasis();
    const witness = await readCheckpointNodeProperty({
      basis, graphName: 'tasks', nodeId: 'n', propertyKey: 'gone', shardReader: new StubShardFactReader(undefined, record),
    });
    expect(witness.checkpointLifecycle.kind === 'witnessed' && witness.checkpointLifecycle.baseRegisterCleared).toBe(true);

    await expect(readCheckpointNodeProperty({
      basis, graphName: 'tasks', nodeId: 'n', propertyKey: 'gone', shardReader: new StubShardFactReader('corrupt', record),
    })).rejects.toThrow(QueryError);

    expect(() => new NodeLifecycleRecord({
      nodeId: 'n', birth: null, clear: null, pendingRemoves: [],
      registers: [], clearedRegisters: ['missing'], tombstonedDots: [], liveDots: null,
    })).toThrow(WarpError);
    expect(() => decodeNodeLifecycleShard({
      schemaVersion: 3,
      entries: [['n', [null, null, [], [['gone', [3, 'alice', SHA_2, 0], false]], []]]],
    }, path)).toThrow('cleared register marker');
    expect(() => decodeNodeLifecycleShard({
      schemaVersion: 3,
      entries: [['n', [null, null, [], [['gone']], []]]],
    }, path)).toThrow('expected register tuple');
  });

  it('F-4: skips cleared registers in findAttachedData and allows removeNode under onDeleteWithData: reject', () => {
    const state = WarpState.empty();
    const e1 = new EventId(1, 'alice', SHA_1, 0);
    const e2 = new EventId(2, 'alice', SHA_2, 0);
    new NodeAdd('task:1', new Dot('alice', 1)).mutate(state, e1);
    new NodePropSet('task:1', 'title', 'hello').mutate(state, e1);
    expect(findAttachedData(state, 'task:1').hasData).toBe(true);

    new PropertyClear('task:1', 'title').mutate(state, e2);
    expect(findAttachedData(state, 'task:1')).toEqual({ edges: [], props: [], hasData: false });

    const builder = makeBuilder(state, 'reject');
    expect(() => builder.removeNode('task:1')).not.toThrow();
  });

  it('F-7: TemporalQuery omits cleared properties while preserving explicit null', async () => {
    const patches = [
      {
        sha: SHA_1,
        patch: new Patch({
          schema: 2, writer: 'alice', lamport: 1, context: {},
          ops: [
            new NodeAdd('X', new Dot('alice', 1)),
            new NodePropSet('X', 'gone', 'v1'),
            new NodePropSet('X', 'note', null),
          ],
        }),
      },
      {
        sha: SHA_2,
        patch: new Patch({
          schema: 2, writer: 'alice', lamport: 2, context: {},
          ops: [new PropertyClear('X', 'gone')],
        }),
      },
    ];
    const tq = new TemporalQuery({
      loadAllPatches: async () => await Promise.resolve(patches),
      loadCheckpoint: async () => await Promise.resolve(null),
    });
    expect(await tq.eventually('X', (n) => !Object.hasOwn(n.props, 'gone') && n.props['note'] === null)).toBe(true);
  });

  it('F-8 & F-12: accepts vm cross-realm plain objects, handles null-proto tokens safely, and rejects non-enumerable keys', () => {
    const crossUnset = vm.runInNewContext('({ schema: "git-warp.intent/v1", kind: "property.unset" })');
    expect(isUnsetMarker(crossUnset)).toBe(true);

    const crossDesc = vm.runInNewContext(
      '({ schema: "git-warp.intent/v1", kind: "node.put", id: "n1", props: { meta: { nested: 1 } } })',
    );
    const wrapped = Intent.from(crossDesc);
    expect(wrapped.descriptor).toEqual({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.put',
      id: 'n1',
      props: { meta: { nested: 1 } },
    });

    const crossDate = vm.runInNewContext('new Date()');
    expect(isUnsetMarker(crossDate)).toBe(false);
    expect(() => normalizeCanonicalDescriptor(crossDate)).toThrow(expect.objectContaining({ code: 'E_INTENT_DESCRIPTOR' }));

    const nullProtoToken: object = Object.create(null);
    expect(() => normalizeCanonicalDescriptor({ schema: nullProtoToken, kind: 'node.remove', id: 'a' }))
      .toThrow(expect.objectContaining({ code: 'E_INTENT_SCHEMA' }));
    expect(() => normalizeCanonicalDescriptor({ schema: CANONICAL_INTENT_SCHEMA, kind: nullProtoToken, id: 'a' }))
      .toThrow(expect.objectContaining({ code: 'E_INTENT_KIND' }));

    const hiddenDesc = { schema: CANONICAL_INTENT_SCHEMA, kind: 'node.remove', id: 'a' };
    Object.defineProperty(hiddenDesc, 'hidden', { value: 1, enumerable: false });
    expect(() => normalizeCanonicalDescriptor(hiddenDesc)).toThrow(expect.objectContaining({ code: 'E_INTENT_DESCRIPTOR' }));

    const nonEnumUnset = {};
    Object.defineProperty(nonEnumUnset, 'schema', { value: CANONICAL_INTENT_SCHEMA, enumerable: false });
    Object.defineProperty(nonEnumUnset, 'kind', { value: 'property.unset', enumerable: true });
    expect(isUnsetMarker(nonEnumUnset)).toBe(false);

    expect(normalizeCanonicalDescriptor({
      schema: CANONICAL_INTENT_SCHEMA,
      kind: 'node.create',
      id: 'n:undef',
      props: undefined,
    })).toEqual({ schema: CANONICAL_INTENT_SCHEMA, kind: 'node.create', id: 'n:undef' });
  });

  it('F-10: WarpCore/PatchController.join counts cleared-state transitions even when both values are null', async () => {
    const app = await openMemoryWarpApp({
      persistence: new InMemoryGraphAdapter(),
      graphName: 'tasks',
      writerId: 'alice',
    });
    const core = app.core();
    await core.patch((p) => {
      p.addNode('n').setProperty('n', 'note', null);
    });
    await core.materialize();

    const other = WarpState.empty();
    const e1 = new EventId(1, 'alice', SHA_1, 0);
    const e2 = new EventId(10, 'bob', SHA_2, 0);
    new NodeAdd('n', new Dot('alice', 1)).mutate(other, e1);
    new PropertyClear('n', 'note').mutate(other, e2);

    const { receipt } = core.join(other);
    expect(receipt.propsChanged).toBe(1);
  });

  it('F-11: CheckpointSerializer and WarpStateCborCodec reject invalid cleared register payloads', () => {
    const cbor = new CborCodec();
    const lifecycle = new CborFullStateLifecycleDecoder(cbor);
    const eventId = { lamport: 1, writerId: 'alice', patchSha: SHA_1, opIndex: 0 };

    const makeCheckpoint = (propEntry: readonly [string, Record<string, unknown>]) => cbor.encode({
      version: 'full-v7',
      nodeAlive: { entries: [], tombstones: [] },
      edgeAlive: { entries: [], tombstones: [] },
      prop: [propEntry],
      observedFrontier: {},
      edgeBirthEvent: [],
      nodeBirthEvent: [],
      nodeClearEvent: [],
      edgeClearEvent: [],
      nodePendingRemoveEvents: [],
      edgePendingRemoveEvents: [],
    });

    expect(() => deserializeFullState(
      makeCheckpoint(['n\0k', { eventId, value: 'not-null', cleared: true }]),
      { codec: cbor, lifecycle },
    )).toThrow(CrdtError);

    expect(() => deserializeFullState(
      makeCheckpoint(['n\0k', { eventId, value: null, cleared: false }]),
      { codec: cbor, lifecycle },
    )).toThrow(CrdtError);

    const badFullState = cbor.encode({
      version: 'full-v5',
      nodeAlive: { entries: [], tombstones: [] },
      edgeAlive: { entries: [], tombstones: [] },
      prop: [['n\0k', { eventId, value: 'not-null', cleared: true }]],
      observedFrontier: {},
      edgeBirthEvent: [],
    });
    expect(() => decodeCanonicalWarpFullState(badFullState, cbor)).toThrow(WarpError);
  });
});
