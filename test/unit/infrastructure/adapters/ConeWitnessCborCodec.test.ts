import { describe, expect, it, vi } from 'vitest';
import ConeBasisWitness from '../../../../src/domain/services/cone/ConeBasisWitness.ts';
import ConeWitnessCborCodec from '../../../../src/infrastructure/adapters/ConeWitnessCborCodec.ts';
import { CborCodec } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import type { CodecDecodeBound } from '../../../../src/ports/CodecPort.ts';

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
          target: { kind: 'set', set: 'node' },
          intrinsicFinding: 'wrong-or-set',
          witnessedInSet: 'edge',
        },
        {
          patchSha: SHA_A,
          patchWriter: 'dave',
          writer: 'bob',
          counter: 3,
          target: { kind: 'owner-closure', sets: ['edge', 'node'] },
          intrinsicFinding: 'absent-in-cut',
          witnessedInSet: null,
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
    const decoded = codec.decode(bytesA);
    expect(decoded.equals(witnessA)).toBe(true);
    expect(new Uint8Array(codec.encode(decoded))).toEqual(new Uint8Array(bytesA));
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
      { ...basePayload, witnessedClockCounters: [['bob', 1], ['alice', 1]] },
      { ...basePayload, mintedMaxDots: [['alice', 1], ['alice', 3]] },
      { ...basePayload, mintedMaxDots: [['bob', 1], ['alice', 1]] },
      { ...basePayload, unresolvedDotClaims: [[SHA_A, 'bob', 'alice', 1, { kind: 'set', set: 'node' }, 'absent-in-cut', 'node']] },
      { ...basePayload, unresolvedDotClaims: [[SHA_A, 'bob', 'alice', 1, { kind: 'set', set: 'node' }, 'wrong-or-set', 'node']] },
      { ...basePayload, unresolvedDotClaims: [[SHA_A, 'bob', 'alice', 1, { kind: 'owner-closure', sets: [] }, 'absent-in-cut', null]] },
      { ...basePayload, unresolvedDotClaims: [[SHA_A, 'bob', 'alice', 1, { kind: 'owner-closure', sets: ['node', 'edge'] }, 'absent-in-cut', null]] },
      { ...basePayload, unresolvedDotClaims: [[SHA_A, 'bob', 'alice', 1, { kind: 'owner-closure', sets: ['edge', 'edge'] }, 'absent-in-cut', null]] },
      {
        ...basePayload,
        unresolvedDotClaims: [
          [SHA_B, 'carol', 'alice', 1, { kind: 'set', set: 'node' }, 'absent-in-cut', null],
          [SHA_A, 'bob', 'alice', 1, { kind: 'set', set: 'node' }, 'absent-in-cut', null],
        ],
      },
      { ...basePayload, unsatisfiedDotRequirements: [['alice', 1, 'bad-kind', SHA_A, 'bob']] },
      {
        ...basePayload,
        unsatisfiedDotRequirements: [
          ['bob', 1, 'dot', SHA_A, 'carol'],
          ['alice', 1, 'dot', SHA_A, 'carol'],
        ],
      },
      { ...basePayload, unsatisfiedLamportRequirements: [['alice', 0, SHA_A, 'bob']] },
      {
        ...basePayload,
        unsatisfiedLamportRequirements: [
          ['bob', 1, SHA_A, 'carol'],
          ['alice', 1, SHA_A, 'carol'],
        ],
      },
    ];
    for (const payload of corruptPayloads) {
      const encoded = cbor.encode(payload);
      expect(() => codec.decode(encoded)).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
    }

    // Underlying codec decodeWithin failure surfaces as E_CONE_RECORD_CORRUPT.
    const validBytes = codec.encode(ConeBasisWitness.empty());
    const decodeSpy = vi.spyOn(cbor, 'decodeWithin').mockImplementationOnce(() => {
      throw new Error('underlying codec failure');
    });
    try {
      expect(() => codec.decode(validBytes)).toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
    } finally {
      decodeSpy.mockRestore();
    }
  });

  it('enforces byte and structure decode bounds on both encode and decode with E_CONE_RECORD_OVER_BOUND (#1501)', () => {
    const emptyBytes = codec.encode(ConeBasisWitness.empty());
    const byteBound: CodecDecodeBound = {
      maxBytes: 64,
      structureLimits: { maxContainerEntries: 1_000, maxDepth: 16, maxItems: 1_000 },
    };
    const byteBoundedCodec = new ConeWitnessCborCodec(cbor, byteBound);
    expect(() => byteBoundedCodec.encode(ConeBasisWitness.empty()))
      .toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_OVER_BOUND' }));
    expect(() => byteBoundedCodec.decode(emptyBytes))
      .toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_OVER_BOUND' }));

    const structureBound: CodecDecodeBound = {
      maxBytes: 4096,
      structureLimits: { maxContainerEntries: 4, maxDepth: 16, maxItems: 1_000 },
    };
    const structureBoundedCodec = new ConeWitnessCborCodec(cbor, structureBound);
    expect(() => structureBoundedCodec.encode(ConeBasisWitness.empty()))
      .toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_OVER_BOUND' }));
    expect(() => structureBoundedCodec.decode(emptyBytes))
      .toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_OVER_BOUND' }));

    // Malformed CBOR within byte limits still fails as E_CONE_RECORD_CORRUPT rather than E_CONE_RECORD_OVER_BOUND.
    expect(() => byteBoundedCodec.decode(new Uint8Array([0xff, 0xff, 0xff])))
      .toThrow(expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' }));
  });
});
