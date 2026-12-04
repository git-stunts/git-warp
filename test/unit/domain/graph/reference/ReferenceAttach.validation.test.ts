import { describe, expect, it } from 'vitest';
import { intentFromOperation } from '../../../../../src/domain/api/IntentRuntime.ts';
import { referenceIntentFromOperation } from '../../../../../src/domain/api/ReferenceIntentRuntime.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import AttachmentKey from '../../../../../src/domain/graph/AttachmentKey.ts';
import LiveSlotRegister from '../../../../../src/domain/graph/reference/LiveSlotRegister.ts';
import OwnedReferenceAttachment from '../../../../../src/domain/graph/reference/OwnedReferenceAttachment.ts';
import BlobValue from '../../../../../src/domain/types/ops/BlobValue.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import ReferenceAttach from '../../../../../src/domain/types/ops/ReferenceAttach.ts';
import { EventId } from '../../../../../src/domain/utils/EventId.ts';
import ReferenceAttachmentId from '../../../../../src/domain/graph/reference/ReferenceAttachmentId.ts';
import ReferenceState from '../../../../../src/domain/graph/reference/ReferenceState.ts';
import ReferenceStateWireBoundary from '../../../../../src/domain/graph/reference/ReferenceStateWireBoundary.ts';
import { normalizeRawOp } from '../../../../../src/domain/services/OpNormalizer.ts';
import { deserializeFullState, serializeFullState } from '../../../../../src/domain/services/state/CheckpointSerializer.ts';
import CborFullStateLifecycleDecoder from '../../../../../src/infrastructure/adapters/CborFullStateLifecycleDecoder.ts';
import GraphReferenceCborCodec from '../../../../../src/infrastructure/adapters/GraphReferenceCborCodec.ts';
import defaultCborCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import { live, owned } from '../../../../helpers/graphReferenceFixtures.ts';
import { createPatchBuilder } from '../../services/PatchBuilderTestHarness.ts';
import { apply, node, seeded, SLOT, SLOT_NAME, writer, written } from './referenceAttachHarness.ts';

const ALICE = node('user:alice');
const INVALID = expect.objectContaining({ code: 'E_GRAPH_REFERENCE_INVALID' });

function attachOf(reference: ReturnType<typeof owned> | ReturnType<typeof live>): ReferenceAttach {
  const [op] = writer('carol', seeded(['user:alice'])).attachReference(ALICE, SLOT_NAME, reference).build().ops;
  if (!(op instanceof ReferenceAttach)) { throw new Error('expected a ReferenceAttach'); }
  return op;
}

describe('ReferenceAttach construction refusals (#819)', () => {
  it('refuses parts with an empty observed dot, and a live attach that carries reassertion dots', () => {
    const ownedOp = attachOf(owned('team/child'));
    const liveOp = attachOf(live('team/live'));
    expect(() => new ReferenceAttach({ ...ownedOp.parts, observed: [''] })).toThrow(INVALID);
    expect(() => new ReferenceAttach({ ...liveOp.parts, dots: [new Dot('carol', 9)] })).toThrow(INVALID);
  });

  it('refuses an owned attachment with too few or too many reassertion dots, or without its fact', () => {
    const ownedOp = attachOf(owned('team/child'));
    const { payload } = ownedOp;
    if (!(payload instanceof OwnedReferenceAttachment)) { throw new Error('expected an owned attachment'); }
    expect(() => OwnedReferenceAttachment.of(payload.fact, [])).toThrow(INVALID);
    expect(() => OwnedReferenceAttachment.of(payload.fact, [...ownedOp.dots, new Dot('carol', 99)])).toThrow(INVALID);
    expect(() => OwnedReferenceAttachment.of(Object(null), ownedOp.dots)).toThrow(INVALID);
  });
});

describe('LiveSlotRegister (#819)', () => {
  it('refuses parts that are not an owner, slot, live reference and event id, and picks the later event as winner', () => {
    const earlier = new LiveSlotRegister({ owner: ALICE, slot: SLOT, reference: live('team/a'), eventId: new EventId(1, 'a', 'a'.repeat(40), 0) });
    const later = new LiveSlotRegister({ owner: ALICE, slot: SLOT, reference: live('team/b'), eventId: new EventId(2, 'a', 'a'.repeat(40), 0) });
    expect(earlier.winner(later)).toBe(later);
    expect(later.winner(earlier)).toBe(later);
    expect(() => new LiveSlotRegister({ owner: ALICE, slot: new AttachmentKey('x'), reference: Object(owned('team/c')), eventId: later.eventId })).toThrow(INVALID);
  });
});

describe('reference state and checkpoint boundaries (#819)', () => {
  it('reads no incarnation for an attachment that is not admitted, and refuses malformed entries and registers', () => {
    const state = ReferenceState.empty();
    expect(state.incarnation(new ReferenceAttachmentId('carol:7'))).toEqual([]);
    expect(() => state.admitOwned(Object(null), [])).toThrow(INVALID);
    expect(() => state.liveWinner(Object(null))).toThrow(INVALID);
  });

  it('refuses a checkpoint owner that is not [node] or [from, to, label]', () => {
    const codec = new GraphReferenceCborCodec(defaultCborCodec);
    const eventId = { lamport: 1, writerId: 'w', patchSha: 'a'.repeat(40), opIndex: 0 };
    const wire = { owned: [], live: [{ owner: ['a', 'b'], slot: SLOT_NAME, reference: codec.encode(live('team/live')), eventId }] };
    expect(() => ReferenceStateWireBoundary.stateOf(wire, codec)).toThrow(INVALID);
  });

  it('refuses a full-v8 checkpoint without its references field', () => {
    const base = seeded(['user:alice']);
    const state = apply(base, written(writer('carol', base).attachReference(ALICE, SLOT_NAME, live('team/live'))));
    const referenceCodec = new GraphReferenceCborCodec(defaultCborCodec);
    const fields: Record<string, unknown> = { ...Object(defaultCborCodec.decode(serializeFullState(state, { codec: defaultCborCodec, referenceCodec }))) };
    delete fields['references'];
    expect(() => deserializeFullState(defaultCborCodec.encode(fields), { codec: defaultCborCodec, lifecycle: new CborFullStateLifecycleDecoder(defaultCborCodec) }))
      .toThrow(expect.objectContaining({ code: 'E_FULL_STATE_REFERENCES_MISSING' }));
  });

  it('refuses a raw ReferenceAttach that the decode boundary did not hydrate', () => {
    expect(() => normalizeRawOp(Object({ type: 'ReferenceAttach' }))).toThrow(expect.objectContaining({ code: 'E_PATCH_UNHYDRATED_OP' }));
  });

  it('refuses a patch builder reference runtime without an activation gate', () => {
    expect(() => createPatchBuilder({ referenceActivation: Object(null) })).toThrow(INVALID);
  });
});

describe('recovering intents from retained operations (#819)', () => {
  it('recovers no reference intent from another operation, and refuses an operation with no intent', () => {
    expect(referenceIntentFromOperation(new NodeAdd('n', new Dot('a', 1)))).toBeNull();
    expect(intentFromOperation(attachOf(live('team/live'))).descriptor.kind).toBe('reference.attach');
    expect(() => intentFromOperation(new BlobValue('n', 'b'.repeat(40)))).toThrow(/unsupported operation BlobValue/);
  });
});
