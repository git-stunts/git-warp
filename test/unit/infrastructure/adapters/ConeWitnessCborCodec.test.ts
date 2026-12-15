import { describe, expect, it } from 'vitest';
import ConeBasisWitness from '../../../../src/domain/services/cone/ConeBasisWitness.ts';
import ConeWitnessCborCodec from '../../../../src/infrastructure/adapters/ConeWitnessCborCodec.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

describe('ConeWitnessCborCodec (#1501)', () => {
  const cbor = new CborCodec();
  const codec = new ConeWitnessCborCodec(cbor);

  it('roundtrips empty and populated witnesses with byte-identical deterministic encoding', () => {
    const empty = ConeBasisWitness.empty();
    const emptyBytes = codec.encode(empty);
    expect(codec.decode(emptyBytes).equals(empty)).toBe(true);

    const witnessA = new ConeBasisWitness({
      witnessedClockCounters: new Map([['bob', 4], ['alice', 2]]),
      mintedMaxDots: new Map([['bob', 3], ['alice', 2]]),
      unresolvedDotClaims: [
        {
          patchSha: SHA_B,
          patchWriter: 'bob',
          writer: 'alice',
          counter: 1,
          target: { kind: 'set', set: 'node' },
          intrinsicFinding: 'absent-in-cut',
          witnessedInSet: null,
        },
        {
          patchSha: SHA_A,
          patchWriter: 'carol',
          writer: 'bob',
          counter: 2,
          target: { kind: 'owner-closure', sets: ['node', 'edge'] },
          intrinsicFinding: 'wrong-or-set',
          witnessedInSet: 'edge',
        },
      ],
      unsatisfiedDotRequirements: [
        { writer: 'alice', required: 5, clockKind: 'dot', patchSha: SHA_B, patchWriter: 'bob' },
        { writer: 'dave', required: 2, clockKind: 'legacy-watermark', patchSha: SHA_A, patchWriter: 'carol' },
      ],
      unsatisfiedLamportRequirements: [
        { writer: 'alice', required: 7, patchSha: SHA_B, patchWriter: 'bob' },
      ],
    });

    const witnessB = new ConeBasisWitness({
      witnessedClockCounters: new Map([['alice', 2], ['bob', 4]]),
      mintedMaxDots: new Map([['alice', 2], ['bob', 3]]),
      unresolvedDotClaims: [...witnessA.unresolvedDotClaims].reverse(),
      unsatisfiedDotRequirements: [...witnessA.unsatisfiedDotRequirements].reverse(),
      unsatisfiedLamportRequirements: [...witnessA.unsatisfiedLamportRequirements],
    });

    const bytesA = codec.encode(witnessA);
    const bytesB = codec.encode(witnessB);
    expect(bytesA).toEqual(bytesB);
    expect(codec.decode(bytesA).equals(witnessA)).toBe(true);
  });

  it('refuses non-witness encodes and malformed, duplicate, or corrupt CBOR payloads with E_CONE_RECORD_CORRUPT', () => {
    // @ts-expect-error Exercise runtime guard on encode.
    expect(() => codec.encode({})).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));

    // Truncated / non-CBOR bytes.
    expect(() => codec.decode(new Uint8Array([0xff, 0xff, 0xff]))).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));

    const basePayload = {
      kind: 'cone-basis-witness',
      version: 1,
      witnessedClockCounters: [['alice', 1]],
      mintedMaxDots: [['alice', 1]],
      unresolvedDotClaims: [],
      unsatisfiedDotRequirements: [],
      unsatisfiedLamportRequirements: [],
    };
    const corruptPayloads: readonly unknown[] = [
      null,
      { ...basePayload, kind: 'other' },
      { ...basePayload, version: 2 },
      { ...basePayload, extra: true },
      { ...basePayload, witnessedClockCounters: [['', 1]] },
      { ...basePayload, witnessedClockCounters: [['alice', 0]] },
      { ...basePayload, witnessedClockCounters: [['alice', 1.5]] },
      { ...basePayload, witnessedClockCounters: [['alice', 1], ['alice', 2]] },
      { ...basePayload, mintedMaxDots: [['alice', 1], ['alice', 3]] },
      { ...basePayload, unresolvedDotClaims: [[SHA_A, 'bob', 'alice', 1, { kind: 'set', set: 'node' }, 'absent-in-cut', 'node']] },
      { ...basePayload, unresolvedDotClaims: [[SHA_A, 'bob', 'alice', 1, { kind: 'owner-closure', sets: [] }, 'absent-in-cut', null]] },
      { ...basePayload, unsatisfiedDotRequirements: [['alice', 1, 'bad-kind', SHA_A, 'bob']] },
      { ...basePayload, unsatisfiedLamportRequirements: [['alice', 0, SHA_A, 'bob']] },
    ];
    for (const payload of corruptPayloads) {
      const encoded = cbor.encode(payload);
      expect(() => codec.decode(encoded)).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
    }
  });
});
