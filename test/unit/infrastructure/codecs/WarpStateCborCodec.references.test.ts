import { describe, expect, it } from 'vitest';
import {
  decodeCanonicalWarpFullState,
  decodeWarpFullState,
  encodeWarpFullState,
} from '../../../../src/infrastructure/adapters/WarpStateCborCodec.ts';
import GraphReferenceCborCodec from '../../../../src/infrastructure/adapters/GraphReferenceCborCodec.ts';
import defaultCodec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import { live, owned } from '../../../helpers/graphReferenceFixtures.ts';
import { apply, node, seeded, SLOT_NAME, writer, written } from '../../domain/graph/reference/referenceAttachHarness.ts';

const ALICE = node('user:alice');

function referencedState() {
  const base = seeded(['user:alice']);
  return apply(base,
    written(writer('carol', base).attachReference(ALICE, SLOT_NAME, owned('team/child'))),
    written(writer('dave', base).attachReference(ALICE, 'mirror', live('team/live'))));
}

describe('WarpStateCborCodec graph references (#819)', () => {
  it('writes a state with graph references as full-v8 and reads every fact back, canonically', () => {
    const state = referencedState();
    const bytes = encodeWarpFullState(state, defaultCodec);
    const envelope: { readonly version: string; readonly references: { readonly owned: readonly { readonly reference: Uint8Array }[] } } = Object(defaultCodec.decode(bytes));
    expect(envelope.version).toBe('full-v8');
    expect(envelope.references.owned[0]?.reference).toEqual(new GraphReferenceCborCodec(defaultCodec).encode(owned('team/child')));
    for (const decoded of [decodeWarpFullState(bytes, defaultCodec), decodeCanonicalWarpFullState(bytes, defaultCodec)]) {
      expect(decoded.references.ownedEntries()).toEqual(state.references.ownedEntries());
      expect(decoded.references.liveRegisters()).toEqual(state.references.liveRegisters());
      expect([...encodeWarpFullState(decoded, defaultCodec)]).toEqual([...bytes]);
    }
  });

  it('keeps writing full-v7 for a state without graph references', () => {
    const envelope: { readonly version: string } = Object(defaultCodec.decode(encodeWarpFullState(seeded(['user:alice']), defaultCodec)));
    expect(envelope.version).toBe('full-v7');
  });

  it('refuses a full-v8 envelope without its references field, and never reads it as empty', () => {
    const fields: Record<string, unknown> = { ...Object(defaultCodec.decode(encodeWarpFullState(referencedState(), defaultCodec))) };
    delete fields['references'];
    const bytes = defaultCodec.encode(fields);
    expect(() => decodeWarpFullState(bytes, defaultCodec)).toThrow(expect.objectContaining({ code: 'E_FULL_STATE_REFERENCES_MISSING' }));
    expect(() => decodeCanonicalWarpFullState(bytes, defaultCodec)).toThrow(expect.objectContaining({ code: 'E_FULL_STATE_REFERENCES_MISSING' }));
  });

  it('refuses a full-v7 envelope that carries a references field', () => {
    const fields: Record<string, unknown> = { ...Object(defaultCodec.decode(encodeWarpFullState(referencedState(), defaultCodec))), version: 'full-v7' };
    expect(() => decodeCanonicalWarpFullState(defaultCodec.encode(fields), defaultCodec)).toThrow(expect.objectContaining({ code: 'E_FULL_STATE_INVALID' }));
  });
});
