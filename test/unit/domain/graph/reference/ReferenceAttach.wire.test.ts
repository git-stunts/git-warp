import { afterEach, describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import ConeFolded from '../../../../../src/domain/services/cone/ConeFolded.ts';
import ConeReferenceRecord from '../../../../../src/domain/services/cone/ConeReferenceRecord.ts';
import EdgeRecord from '../../../../../src/domain/graph/EdgeRecord.ts';
import PatchError from '../../../../../src/domain/errors/PatchError.ts';
import ConeFold from '../../../../../src/domain/services/cone/ConeFold.ts';
import ConeFoldSession from '../../../../../src/domain/services/cone/ConeFoldSession.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import OwnedReferenceAttachment from '../../../../../src/domain/graph/reference/OwnedReferenceAttachment.ts';
import LiveGraphReference from '../../../../../src/domain/graph/reference/LiveGraphReference.ts';
import { applyPatchOp, createEmptyState } from '../../../../../src/domain/services/JoinReducer.ts';
import OpValidator from '../../../../../src/domain/services/OpValidator.ts';
import ReferenceAttach from '../../../../../src/domain/types/ops/ReferenceAttach.ts';
import { EventId } from '../../../../../src/domain/utils/EventId.ts';
import defaultCborCodec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import { hydratePatchAtDecodeBoundary } from '../../../../../src/infrastructure/adapters/PatchHydrationAdapter.ts';
import { live, owned, PIN } from '../../../../helpers/graphReferenceFixtures.ts';
import DotMint from '../../../../../src/domain/crdt/DotMint.ts';
import { createPatchBuilder, createPatchBuilderMockPersistence, createPatchJournal, decodeWrittenPatch } from '../../services/PatchBuilderTestHarness.ts';
import type { ReferenceStateWire } from '../../../../../src/domain/graph/reference/ReferenceStateWireBoundary.ts';
import { deserializeFullState, serializeFullState } from '../../../../../src/domain/services/state/CheckpointSerializer.ts';
import CborFullStateLifecycleDecoder from '../../../../../src/infrastructure/adapters/CborFullStateLifecycleDecoder.ts';
import GraphReferenceCborCodec from '../../../../../src/infrastructure/adapters/GraphReferenceCborCodec.ts';
import decodeReferenceStateWire from '../../../../../src/infrastructure/adapters/ReferenceStateWireDecoder.ts';
import { apply, node, OPEN_ADMISSION, OPEN_GATE, seeded, SLOT_NAME, writer, written } from './referenceAttachHarness.ts';

/** The known operation types of the v20.0.0 reader (`src/domain/services/OpValidator.ts` at tag v20.0.0). */
const V20_RAW_KNOWN_OPS: ReadonlySet<string> = new Set(['NodeAdd', 'NodeRemove', 'EdgeAdd', 'EdgeRemove', 'PropSet', 'BlobValue']);
const V20_CANONICAL_KNOWN_OPS: ReadonlySet<string> = new Set([
  'NodeAdd', 'NodeRemove', 'EdgeAdd', 'EdgeRemove', 'PropSet', 'NodePropSet', 'EdgePropSet', 'BlobValue',
]);

const ALICE = node('user:alice');
const EDGE = EdgeRecord.fromLegacyEdge({ from: 'user:alice', to: 'user:bob', label: 'follows' });

/** The single ReferenceAttach of one built patch. */
function attachOf(ops: readonly unknown[]): ReferenceAttach {
  const [op] = ops;
  if (!(op instanceof ReferenceAttach)) {
    throw new Error('expected one ReferenceAttach');
  }
  return op;
}

/** The patch of an owned attach on `owner`, round-tripped through the CBOR patch codec. */
function roundTrip(build: () => ReturnType<ReturnType<typeof writer>['build']>): { readonly before: ReferenceAttach; readonly after: ReferenceAttach } {
  const patch = build();
  const decoded = hydratePatchAtDecodeBoundary(defaultCborCodec.decode(defaultCborCodec.encode(patch)));
  return { before: attachOf(patch.ops), after: attachOf(decoded.ops) };
}

describe('ReferenceAttach on the wire (#819)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps an owned node attach equal through the CBOR patch codec', () => {
    const base = seeded(['user:alice']);
    const { before, after } = roundTrip(() => writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/child')).build());
    expect(after.payload).toBeInstanceOf(OwnedReferenceAttachment);
    expect({ ...after }).toEqual({ ...before });
    expect(after.fact?.equals(before.fact!)).toBe(true);
  });

  it('keeps an owned edge attach and its three reassertion dots through the CBOR patch codec', () => {
    const base = seeded(['user:alice', 'user:bob'], [EDGE]);
    const { before, after } = roundTrip(() => writer('carol', base).attachReference(EDGE, SLOT_NAME, owned('team/child')).build());
    expect(after.dots).toHaveLength(3);
    expect({ ...after }).toEqual({ ...before });
  });

  it('keeps a live attach without dots through the CBOR patch codec', () => {
    const base = seeded(['user:alice']);
    const { before, after } = roundTrip(() => writer('carol', base).attachReference(ALICE, SLOT_NAME, live('team/live')).build());
    expect(after.payload).toBeInstanceOf(LiveGraphReference);
    expect(after.dots).toEqual([]);
    expect({ ...after }).toEqual({ ...before });
  });

  it('refuses a decoded attach whose owner is not a node or edge tuple', () => {
    const base = seeded(['user:alice']);
    const patch = writer('carol', base).attachReference(ALICE, SLOT_NAME, live('team/live')).build();
    const decoded: { readonly ops: readonly object[] } = Object(defaultCborCodec.decode(defaultCborCodec.encode(patch)));
    const tampered = { ...decoded, ops: decoded.ops.map((op) => ({ ...op, owner: ['a', 'b'] })) };
    expect(() => hydratePatchAtDecodeBoundary(tampered)).toThrow(PatchError);
  });

  it('keeps a remote live locator, and refuses a decoded reference of another kind, without a capability list, or without observed dots', () => {
    const base = seeded(['user:alice']);
    const { before, after } = roundTrip(() => writer('carol', base).attachReference(ALICE, SLOT_NAME, live('team/live', 'https://example.invalid/r.git')).build());
    expect({ ...after }).toEqual({ ...before });
    const patch = writer('carol', base).attachReference(ALICE, SLOT_NAME, live('team/live')).build();
    const decoded: { readonly ops: readonly { readonly reference: object }[] } = Object(defaultCborCodec.decode(defaultCborCodec.encode(patch)));
    const otherKind = { ...decoded, ops: decoded.ops.map((op) => ({ ...op, reference: { ...op.reference, kind: 'mirror' } })) };
    expect(() => hydratePatchAtDecodeBoundary(otherKind)).toThrow(PatchError);
    const noCapabilities = { ...decoded, ops: decoded.ops.map((op) => ({ ...op, reference: { ...op.reference, capabilities: null } })) };
    expect(() => hydratePatchAtDecodeBoundary(noCapabilities)).toThrow("requires string array 'reference.capabilities'");
    const noObserved = { ...decoded, ops: decoded.ops.map((op) => ({ ...op, observed: 'alice:1' })) };
    expect(() => hydratePatchAtDecodeBoundary(noObserved)).toThrow(PatchError);
  });

  it('commits an owned reference by its pinned commitment with zero child reads', async () => {
    const persistence = createPatchBuilderMockPersistence();
    const journal = createPatchJournal(persistence);
    const base = seeded(['user:alice']);
    const builder = createPatchBuilder({
      persistence, patchJournal: journal, writerId: 'carol', lamport: 2, versionVector: base.observedFrontier.clone(),
      dotMint: DotMint.after('carol', 0), getCurrentState: () => base, referenceActivation: OPEN_GATE,
    });
    builder.attachReference(ALICE, SLOT_NAME, owned('team/child'));
    await builder.commit();
    const [attach] = decodeWrittenPatch(persistence).ops;
    expect(attach instanceof ReferenceAttach && attach.payload instanceof OwnedReferenceAttachment
      ? attach.payload.fact.reference : null).toEqual(owned('team/child'));
    const calls = Object.values(persistence).flatMap((port) => (vi.isMockFunction(port) ? port.mock.calls : []));
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((args) => args.some((arg) => typeof arg === 'string' && arg.includes(PIN)))).toEqual([]);
  });

  it('is folded by the cone fold into the owner\'s graph-reference record', async () => {
    const base = seeded(['user:alice']);
    const patch = writer('carol', base).attachReference(ALICE, SLOT_NAME, live('team/live')).build();
    const entry = new PatchEntry({ sha: 'e'.repeat(40), patch });
    const store = new InMemoryConeRecordStore();
    const session = new ConeFoldSession({ store, root: ConeRoot.empty(), source: { feed: new MemoryConeFeed('lane'), lane: 'lane' } });
    await expect(ConeFold.fold(session, entry)).resolves.toBeInstanceOf(ConeFolded);
    expect((await session.read([ConeReferenceRecord.keyOf(ALICE)])).references(ALICE).live).toHaveLength(1);
  });

  it('stores each checkpoint reference as canonical graph-reference bytes and reads them back', () => {
    const base = seeded(['user:alice']);
    const state = apply(base, written(writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/child'))),
      written(writer('dave', base).attachReference(ALICE, 'mirror', live('team/live'))));
    const referenceCodec = new GraphReferenceCborCodec(defaultCborCodec);
    const bytes = serializeFullState(state, { codec: defaultCborCodec, referenceCodec });
    const envelope: { readonly version: string; readonly references: ReferenceStateWire } = Object(defaultCborCodec.decode(bytes));
    expect(envelope.version).toBe('full-v8');
    const [ownedEntry] = envelope.references.owned;
    expect(ownedEntry?.reference).toEqual(referenceCodec.encode(owned('team/child')));
    expect(envelope.references.live[0]?.reference).toEqual(referenceCodec.encode(live('team/live')));
    const reopened = deserializeFullState(bytes, { codec: defaultCborCodec, lifecycle: new CborFullStateLifecycleDecoder(defaultCborCodec, referenceCodec) });
    expect(reopened.references.ownedEntries()).toEqual(state.references.ownedEntries());
    expect(reopened.references.liveRegisters()).toEqual(state.references.liveRegisters());
  });

  it('refuses to write a reference checkpoint without the graph-reference codec', () => {
    const base = seeded(['user:alice']);
    const state = apply(base, written(writer('carol', base).attachReference(ALICE, SLOT_NAME, live('team/live'))));
    expect(() => serializeFullState(state, { codec: defaultCborCodec })).toThrow(expect.objectContaining({ code: 'E_FULL_STATE_REFERENCE_CODEC_MISSING' }));
  });

  it('refuses checkpoint reference bytes that are not a canonical graph reference, or are the wrong kind', () => {
    const referenceCodec = new GraphReferenceCborCodec(defaultCborCodec);
    const owner = ['user:alice'];
    const eventId = { lamport: 1, writerId: 'w', patchSha: 'a'.repeat(40), opIndex: 0 };
    const liveWire = (reference: Uint8Array) => ({ owned: [], live: [{ owner, slot: SLOT_NAME, reference, eventId }] });
    expect(() => decodeReferenceStateWire(liveWire(new Uint8Array([1, 2, 3])), referenceCodec)).toThrow(expect.objectContaining({ code: 'E_INVALID_FULL_STATE_REFERENCES' }));
    expect(() => decodeReferenceStateWire(liveWire(referenceCodec.encode(owned('team/child'))), referenceCodec))
      .toThrow(expect.objectContaining({ code: 'E_INVALID_FULL_STATE_REFERENCES' }));
    expect(() => decodeReferenceStateWire({ owned: [], live: [{ owner, slot: SLOT_NAME, reference: 'x', eventId }] }, referenceCodec))
      .toThrow(expect.objectContaining({ code: 'E_INVALID_FULL_STATE_REFERENCES' }));
  });

  it('is a type outside the v20 reader known-op sets, which differ from the current sets by ReferenceAttach and PropertyClear only', () => {
    expect(V20_RAW_KNOWN_OPS.has('ReferenceAttach')).toBe(false);
    expect(V20_CANONICAL_KNOWN_OPS.has('ReferenceAttach')).toBe(false);
    expect(new Set([...V20_RAW_KNOWN_OPS, 'PropertyClear', 'ReferenceAttach'])).toEqual(OpValidator.RAW_KNOWN_OPS);
    expect(new Set([...V20_CANONICAL_KNOWN_OPS, 'PropertyClear', 'ReferenceAttach'])).toEqual(OpValidator.CANONICAL_KNOWN_OPS);
  });

  it('is refused with E_PATCH_UNKNOWN_OP by a reducer that has the v20 known-op sets', () => {
    vi.spyOn(OpValidator, 'isKnownRaw').mockImplementation((op) => V20_RAW_KNOWN_OPS.has(String(Reflect.get(Object(op), 'type'))));
    vi.spyOn(OpValidator, 'isKnownCanonical').mockImplementation((op) => V20_CANONICAL_KNOWN_OPS.has(String(Reflect.get(Object(op), 'type'))));
    const base = seeded(['user:alice']);
    const op = attachOf(writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/child')).build().ops);
    const state = createEmptyState();
    let refusal: unknown = null;
    try {
      // A v20 reader has no owned-reference gate; the open policy isolates its op-knowledge refusal.
      applyPatchOp(state, op, new EventId(1, 'carol', 'a'.repeat(40), 0), OPEN_ADMISSION);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(PatchError);
    expect(refusal).toMatchObject({ code: 'E_PATCH_UNKNOWN_OP', context: { opType: 'ReferenceAttach' } });
    expect(state.references.isEmpty).toBe(true);
  });
});
