import { describe, expect, it } from 'vitest';

import VersionVector from '../../../../../src/domain/crdt/VersionVector.ts';
import ProvenanceIndex from '../../../../../src/domain/services/provenance/ProvenanceIndex.ts';
import {
  deserializeAppliedVV,
  deserializeCheckpointStateEnvelope,
  deserializeFullState,
  serializeAppliedVV,
  serializeCheckpointStateEnvelope,
  serializeFullState,
  type CheckpointStateEnvelopeBuffers,
} from '../../../../../src/domain/services/state/CheckpointSerializer.ts';
import CborFullStateLifecycleDecoder from '../../../../../src/infrastructure/adapters/CborFullStateLifecycleDecoder.ts';
import codec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import { fixtureToState, makeFixture } from '../../../../helpers/fixtureDsl.ts';

const missingCodec = { code: 'E_CODEC_REQUIRED' };
const state = fixtureToState(makeFixture({
  nodes: ['A', 'B'],
  edges: [{ from: 'A', to: 'B', label: 'knows' }],
  props: [{ nodeId: 'A', key: 'name', value: 'Ada' }],
}));

function bytesOf(buffers: CheckpointStateEnvelopeBuffers): Array<[string, number[]]> {
  return Object.entries(buffers).map(([name, bytes]) => [name, [...bytes]]);
}

function expectEachToRefuse(omissions: ReadonlyArray<() => void>): void {
  for (const omit of omissions) {
    expect(omit).toThrowError(expect.objectContaining(missingCodec));
  }
}

describe('checkpoint and provenance serialization codec requirement', () => {
  it('requires the codec on full-state helpers', () => {
    const bytes = serializeFullState(state, { codec });

    expectEachToRefuse([
      // @ts-expect-error -- the options object is required
      () => serializeFullState(state),
      // @ts-expect-error -- the codec option is required
      () => serializeFullState(state, {}),
      // @ts-expect-error -- the options object is required
      () => deserializeFullState(bytes),
      // @ts-expect-error -- the codec option is required
      () => deserializeFullState(bytes, {}),
    ]);
    const restored = deserializeFullState(bytes, { codec, lifecycle: new CborFullStateLifecycleDecoder(codec) });
    expect(restored.nodeAlive.contains('A')).toBe(true);
    expect([...serializeFullState(restored, { codec })]).toEqual([...bytes]);
  });

  it('reports a missing full-state buffer before a missing codec', () => {
    // @ts-expect-error -- an untyped caller can omit the buffer and the options object
    expect(() => deserializeFullState(null)).toThrowError(expect.objectContaining({ code: 'E_CHECKPOINT_STATE_BUFFER_MISSING' }));
  });

  it('requires the codec on state-envelope helpers', () => {
    const buffers = serializeCheckpointStateEnvelope(state, { codec });

    expectEachToRefuse([
      // @ts-expect-error -- the options object is required
      () => serializeCheckpointStateEnvelope(state),
      // @ts-expect-error -- the codec option is required
      () => serializeCheckpointStateEnvelope(state, {}),
      // @ts-expect-error -- the options object is required
      () => deserializeCheckpointStateEnvelope(buffers),
      // @ts-expect-error -- the codec option is required
      () => deserializeCheckpointStateEnvelope(buffers, {}),
    ]);
    const restored = deserializeCheckpointStateEnvelope(buffers, { codec });
    expect(restored.nodeAlive.contains('A')).toBe(true);
    expect(bytesOf(serializeCheckpointStateEnvelope(restored, { codec }))).toEqual(bytesOf(buffers));
  });

  it('requires the codec on applied version vector helpers', () => {
    const vector = VersionVector.from({ alice: 2 });
    const bytes = serializeAppliedVV(vector, { codec });

    expectEachToRefuse([
      // @ts-expect-error -- the options object is required
      () => serializeAppliedVV(vector),
      // @ts-expect-error -- the codec option is required
      () => serializeAppliedVV(vector, {}),
      // @ts-expect-error -- the options object is required
      () => deserializeAppliedVV(bytes),
      // @ts-expect-error -- the codec option is required
      () => deserializeAppliedVV(bytes, {}),
    ]);
    expect(bytes).toEqual(codec.encode({ alice: 2 }));
    expect(deserializeAppliedVV(bytes, { codec }).get('alice')).toBe(2);
  });

  it('requires the codec on provenance index helpers', () => {
    const index = ProvenanceIndex.empty().addPatch('abcd', ['node:b'], ['node:a']);
    const bytes = index.serialize({ codec });

    expectEachToRefuse([
      // @ts-expect-error -- the options object is required
      () => index.serialize(),
      // @ts-expect-error -- the codec option is required
      () => index.serialize({}),
      // @ts-expect-error -- the options object is required
      () => ProvenanceIndex.deserialize(bytes),
      // @ts-expect-error -- the codec option is required
      () => ProvenanceIndex.deserialize(bytes, {}),
    ]);
    expect(bytes).toEqual(codec.encode({
      version: 1,
      entries: [['node:a', ['abcd']], ['node:b', ['abcd']]],
    }));
    expect(ProvenanceIndex.deserialize(bytes, { codec }).toJSON()).toEqual(index.toJSON());
  });
});
