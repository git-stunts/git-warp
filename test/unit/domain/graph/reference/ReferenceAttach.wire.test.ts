import { afterEach, describe, expect, it, vi } from 'vitest';
import PatchEntry from '../../../../../src/domain/artifacts/PatchEntry.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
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
import { live, owned } from '../../../../helpers/graphReferenceFixtures.ts';
import { node, seeded, SLOT_NAME, writer } from './referenceAttachHarness.ts';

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

  it('is refused by the cone fold, which has no graph-reference record family yet, before it reads a record', async () => {
    const base = seeded(['user:alice']);
    const patch = writer('carol', base).attachReference(ALICE, SLOT_NAME, live('team/live')).build();
    const entry = new PatchEntry({ sha: 'e'.repeat(40), patch });
    const store = new InMemoryConeRecordStore();
    const session = new ConeFoldSession({ store, root: ConeRoot.empty(), source: { feed: new MemoryConeFeed('lane'), lane: 'lane' } });
    await expect(ConeFold.fold(session, entry)).rejects.toMatchObject({ code: 'E_CONE_REFERENCES_UNSUPPORTED' });
    await expect(ConeFold.fold(session, entry)).rejects.toBeInstanceOf(ConeRecordError);
  });

  it('is a type outside the v20 reader known-op sets, which differ from the current sets by ReferenceAttach only', () => {
    expect(V20_RAW_KNOWN_OPS.has('ReferenceAttach')).toBe(false);
    expect(V20_CANONICAL_KNOWN_OPS.has('ReferenceAttach')).toBe(false);
    expect(new Set([...V20_RAW_KNOWN_OPS, 'ReferenceAttach'])).toEqual(OpValidator.RAW_KNOWN_OPS);
    expect(new Set([...V20_CANONICAL_KNOWN_OPS, 'ReferenceAttach'])).toEqual(OpValidator.CANONICAL_KNOWN_OPS);
  });

  it('is refused with E_PATCH_UNKNOWN_OP by a reducer that has the v20 known-op sets', () => {
    vi.spyOn(OpValidator, 'isKnownRaw').mockImplementation((op) => V20_RAW_KNOWN_OPS.has(String(Reflect.get(Object(op), 'type'))));
    vi.spyOn(OpValidator, 'isKnownCanonical').mockImplementation((op) => V20_CANONICAL_KNOWN_OPS.has(String(Reflect.get(Object(op), 'type'))));
    const base = seeded(['user:alice']);
    const op = attachOf(writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/child')).build().ops);
    const state = createEmptyState();
    let refusal: unknown = null;
    try {
      applyPatchOp(state, op, new EventId(1, 'carol', 'a'.repeat(40), 0));
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(PatchError);
    expect(refusal).toMatchObject({ code: 'E_PATCH_UNKNOWN_OP', context: { opType: 'ReferenceAttach' } });
    expect(state.references.isEmpty).toBe(true);
  });
});
