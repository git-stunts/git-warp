import { describe, expect, it } from 'vitest';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import { LWWRegister } from '../../../src/domain/crdt/LWW.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import PropertyClear from '../../../src/domain/types/ops/PropertyClear.ts';
import { EventId } from '../../../src/domain/utils/EventId.ts';
import WarpState from '../../../src/domain/services/state/WarpState.ts';
import { projectState } from '../../../src/domain/services/state/StateSerializer.ts';
import NodePropertyProjection from '../../../src/domain/services/NodePropertyProjection.ts';
import { diffStates } from '../../../src/domain/services/state/StateDiff.ts';
import { serializeFullState, deserializeFullState } from '../../../src/domain/services/state/CheckpointSerializer.ts';
import ConeNodeRecord from '../../../src/domain/services/cone/ConeNodeRecord.ts';
import ConeRecordCborCodec from '../../../src/infrastructure/adapters/ConeRecordCborCodec.ts';
import { CborCodec } from '../../../src/infrastructure/codecs/CborCodec.ts';
import type { DecodedPatch } from '../../../src/domain/services/sync/syncPatchLoader.ts';
import CborFullStateLifecycleDecoder from '../../../src/infrastructure/adapters/CborFullStateLifecycleDecoder.ts';
import { decodeCanonicalWarpFullState, encodeWarpFullState } from '../../../src/infrastructure/adapters/WarpStateCborCodec.ts';
import OpValidator from '../../../src/domain/services/OpValidator.ts';
import { hydrateKnownDecodedOp, normalizeRawOp } from '../../../src/domain/services/OpNormalizer.ts';
import { hydrateDecodedPatch } from '../../../src/domain/services/PatchHydrator.ts';
import { readSyncIngressPatch } from '../../../src/domain/services/sync/SyncIngressAdmission.ts';
import SchemaUnsupportedError from '../../../src/domain/errors/SchemaUnsupportedError.ts';
import { applyWithDiff, applyWithReceipt } from '../../../src/domain/services/JoinReducer.ts';
import VersionVector from '../../../src/domain/crdt/VersionVector.ts';
import { UNSET_MARKER } from '../../../src/domain/api/UnsetMarker.ts';
import {
  createPatchBuilder,
  createPatchBuilderMockPersistence,
} from './services/PatchBuilderTestHarness.ts';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);

describe('PropertyClear and LWWRegister clear semilattice (#1451)', () => {
  it('satisfies commutativity, associativity, and idempotence across set and clear events', () => {
    const e1 = new EventId(1, 'alice', SHA_A, 0);
    const e2 = new EventId(2, 'bob', SHA_B, 0);
    const e3 = new EventId(3, 'alice', SHA_C, 0);

    const set1 = LWWRegister.set(e1, 'initial');
    const clear2 = LWWRegister.clear(e2);
    const set3 = LWWRegister.set(e3, 'restored');

    expect(set1.cleared).toBe(false);
    expect(clear2.cleared).toBe(true);
    expect(clear2.value).toBeNull();
    expect(LWWRegister.value(clear2)).toBeUndefined();

    // Commutativity
    expect(LWWRegister.max(set1, clear2)).toBe(clear2);
    expect(LWWRegister.max(clear2, set1)).toBe(clear2);
    expect(LWWRegister.max(clear2, set3)).toBe(set3);
    expect(LWWRegister.max(set3, clear2)).toBe(set3);

    // Associativity
    expect(LWWRegister.max(LWWRegister.max(set1, clear2), set3)).toBe(
      LWWRegister.max(set1, LWWRegister.max(clear2, set3)),
    );

    // Idempotence
    expect(LWWRegister.max(clear2, clear2)).toBe(clear2);
  });

  it('hides cleared properties in projections and diffs while keeping explicit null values visible', () => {
    const before = WarpState.empty();
    const e1 = new EventId(1, 'alice', SHA_A, 0);
    const e2 = new EventId(1, 'alice', SHA_A, 1);
    const e3 = new EventId(1, 'alice', SHA_A, 2);
    new NodeAdd('task:1', new Dot('alice', 1)).mutate(before, e1);
    new NodePropSet('task:1', 'assignee', 'alice').mutate(before, e2);
    new NodePropSet('task:1', 'note', null).mutate(before, e3);

    const after = before.clone();
    const e4 = new EventId(2, 'alice', SHA_B, 0);
    new PropertyClear('task:1', 'assignee').mutate(after, e4);

    const projected = projectState(after);
    expect(projected.props).toEqual([{ node: 'task:1', key: 'note', value: null }]);

    const nodeProps = NodePropertyProjection.forNode(after, 'task:1');
    expect(nodeProps.map((record) => [record.key.toString(), record.value.toPropValue()])).toEqual([
      ['note', null],
    ]);

    const diff = diffStates(before, after);
    expect(diff.props.removed).toEqual([
      expect.objectContaining({ nodeId: 'task:1', propKey: 'assignee', oldValue: 'alice' }),
    ]);
    expect(diff.props.set).toEqual([]);
  });

  it('round-trips cleared registers through ConeRecordCborCodec, CheckpointSerializer, and WarpStateCborCodec without changing non-clear wire bytes', () => {
    const cbor = new CborCodec();
    const coneCodec = new ConeRecordCborCodec(cbor);
    const e1 = new EventId(1, 'alice', SHA_A, 0);
    const e2 = new EventId(2, 'bob', SHA_B, 0);

    const nonClearRecord = new ConeNodeRecord({
      nodeId: 'task:1',
      addDots: new Set(['alice:1']),
      tombstones: new Set(),
      birth: e1,
      clear: null,
      props: new Map([['note', LWWRegister.set(e1, null)]]),
    });
    const decodedRawNonClear = cbor.decode<Record<string, unknown>>(coneCodec.encode(nonClearRecord));
    expect(decodedRawNonClear['props']).toEqual([['note', [1, 'alice', SHA_A, 0], null]]);

    const clearedRecord = new ConeNodeRecord({
      nodeId: 'task:1',
      addDots: new Set(['alice:1']),
      tombstones: new Set(),
      birth: e1,
      clear: null,
      props: new Map([
        ['assignee', LWWRegister.clear(e2)],
        ['note', LWWRegister.set(e1, null)],
      ]),
    });
    const encodedCleared = coneCodec.encode(clearedRecord);
    const decodedRawCleared = cbor.decode<Record<string, unknown>>(encodedCleared);
    expect(decodedRawCleared['props']).toEqual([
      ['assignee', [2, 'bob', SHA_B, 0]],
      ['note', [1, 'alice', SHA_A, 0], null],
    ]);

    const roundTripped = coneCodec.decode(encodedCleared);
    expect(roundTripped).toBeInstanceOf(ConeNodeRecord);
    if (roundTripped instanceof ConeNodeRecord) {
      expect(roundTripped.props.get('assignee')?.cleared).toBe(true);
      expect(roundTripped.props.get('note')?.cleared).toBe(false);
      expect(roundTripped.props.get('note')?.value).toBeNull();
      expect(roundTripped.equals(clearedRecord)).toBe(true);
    }

    const state = WarpState.empty();
    new NodeAdd('task:1', new Dot('alice', 1)).mutate(state, e1);
    new NodePropSet('task:1', 'note', null).mutate(state, e1);
    new PropertyClear('task:1', 'assignee').mutate(state, e2);

    const checkpointBytes = serializeFullState(state, { codec: cbor });
    const rawCheckpoint = cbor.decode<Record<string, unknown>>(checkpointBytes);
    expect(rawCheckpoint['prop']).toEqual([
      ['task:1\0assignee', { eventId: { lamport: 2, opIndex: 0, patchSha: SHA_B, writerId: 'bob' }, value: null, cleared: true }],
      ['task:1\0note', { eventId: { lamport: 1, opIndex: 0, patchSha: SHA_A, writerId: 'alice' }, value: null }],
    ]);

    const lifecycle = new CborFullStateLifecycleDecoder(cbor);
    const checkpointState = deserializeFullState(checkpointBytes, { codec: cbor, lifecycle });
    expect(checkpointState.getNodeProp('task:1', 'assignee')?.cleared).toBe(true);
    expect(checkpointState.getNodeProp('task:1', 'note')?.cleared).toBe(false);
    expect(checkpointState.getNodeProp('task:1', 'note')?.value).toBeNull();

    const canonicalFullBytes = encodeWarpFullState(state, cbor);
    const canonicalState = decodeCanonicalWarpFullState(canonicalFullBytes, cbor);
    expect(canonicalState.getNodeProp('task:1', 'assignee')?.cleared).toBe(true);
    expect(canonicalState.getNodeProp('task:1', 'note')?.cleared).toBe(false);
  });

  it('admits PropertyClear at patch hydration and sync ingress while failing closed on unknown op types', () => {
    const rawClear = { type: 'PropertyClear', node: 'task:1', key: 'assignee' };
    expect(OpValidator.isKnownRaw(rawClear)).toBe(true);
    expect(OpValidator.isKnownCanonical(rawClear)).toBe(true);

    const hydrated = hydrateKnownDecodedOp(rawClear);
    expect(hydrated).toBeInstanceOf(PropertyClear);
    expect(normalizeRawOp(rawClear)).toBeInstanceOf(PropertyClear);

    const patch = hydrateDecodedPatch({
      schema: 2,
      writer: 'alice',
      lamport: 2,
      context: { alice: 1 },
      ops: [rawClear],
    }, undefined);
    expect(patch.ops[0]).toBeInstanceOf(PropertyClear);

    const cbor = new CborCodec();
    const ingressPatch = cbor.decode<DecodedPatch>(cbor.encode({
      schema: 2,
      writer: 'alice',
      lamport: 2,
      context: { alice: 1 },
      ops: [rawClear],
    }));
    const ingress = readSyncIngressPatch({
      writerId: 'alice',
      sha: SHA_A,
      patch: ingressPatch,
    });
    expect(ingress.ops[0]).toBeInstanceOf(PropertyClear);

    const unknownPatch = cbor.decode<DecodedPatch>(cbor.encode({
      schema: 2,
      writer: 'alice',
      lamport: 2,
      context: { alice: 1 },
      ops: [{ type: 'FutureUnknownOp', node: 'task:1' }],
    }));
    expect(() => readSyncIngressPatch({
      writerId: 'alice',
      sha: SHA_B,
      patch: unknownPatch,
    })).toThrow(SchemaUnsupportedError);
  });

  it('produces receipts and diffs when PropertyClear runs through JoinReducer', () => {
    const state = WarpState.empty();
    const setupPatch = {
      schema: 2 as const,
      writer: 'alice',
      lamport: 1,
      context: VersionVector.empty(),
      ops: [
        new NodeAdd('task:1', new Dot('alice', 1)),
        new NodePropSet('task:1', 'assignee', 'alice'),
      ],
    };
    applyWithReceipt(state, setupPatch, SHA_A);

    const clearPatch = {
      schema: 2 as const,
      writer: 'alice',
      lamport: 2,
      context: VersionVector.from({ alice: 1 }),
      ops: [new PropertyClear('task:1', 'assignee')],
    };
    const { receipt } = applyWithReceipt(state.clone(), clearPatch, SHA_B);
    expect(receipt.ops).toEqual([
      expect.objectContaining({ op: 'PropertyClear', target: 'task:1\0assignee', result: 'applied' }),
    ]);

    const { diff } = applyWithDiff(state.clone(), clearPatch, SHA_B);
    expect(diff.propsChanged).toEqual([
      expect.objectContaining({ nodeId: 'task:1', key: 'assignee', prevValue: 'alice', value: undefined }),
    ]);
  });

  it('tracks snapshot state and in-batch node lifecycles in PatchBuilderCanonicalNodeRuntime', () => {
    const persistence = createPatchBuilderMockPersistence();
    const state = WarpState.empty();
    const e1 = new EventId(1, 'alice', SHA_A, 0);
    new NodeAdd('task:live', new Dot('alice', 1)).mutate(state, e1);
    new NodePropSet('task:live', 'oldKey', 'oldVal').mutate(state, e1);
    new NodePropSet('task:live', 'keepKey', 'keepVal').mutate(state, e1);

    const builder = createPatchBuilder({
      persistence,
      graphName: 'tasks',
      writerId: 'alice',
      lamport: 2,
      versionVector: VersionVector.from({ alice: 1 }),
      getCurrentState: () => state,
    });

    // Absent node in snapshot: putNode clears nothing, createNode + patchNode + putNode
    builder.putNode('task:absent', { a: 1 });
    builder.patchNode('task:absent', { a: UNSET_MARKER, b: 2 });
    builder.putNode('task:absent', { c: 3 });

    // Live node in snapshot: putNode clears observed oldKey while keeping keepKey,
    // then removeNode -> createNode -> putNode exercises in-batch lifecycle scanning
    builder.putNode('task:live', { keepKey: 'updated' });
    builder.removeNode('task:live');
    builder.createNode('task:live', { fresh: true });
    builder.putNode('task:live', { final: true });

    const ops = builder.build().ops;
    const clearedKeys = ops
      .filter((op): op is PropertyClear => op instanceof PropertyClear)
      .map((op) => `${op.node}:${op.key}`);
    expect(clearedKeys).toContain('task:absent:a');
    expect(clearedKeys).toContain('task:absent:b');
    expect(clearedKeys).toContain('task:live:oldKey');
    expect(clearedKeys).toContain('task:live:fresh');
  });
});
