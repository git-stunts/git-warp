import { describe, expect, it } from 'vitest';
import ConeBasisWitness, { type ConeBasisWitnessFields } from '../../../../../src/domain/services/cone/ConeBasisWitness.ts';
import { reconstructExactDotMembership } from '../../../../../src/domain/services/cone/recovery/ConeBasisWitnessExtension.ts';
import ConeWitnessCborCodec from '../../../../../src/infrastructure/adapters/ConeWitnessCborCodec.ts';
import { CborCodec } from '../../../../../src/infrastructure/codecs/CborCodec.ts';

type ClaimFields = ConeBasisWitnessFields['unresolvedDotClaims'];

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const ABSENT = { intrinsicFinding: 'absent-in-cut', witnessedInSet: null } as const;

/**
 * Nine claims in the canonical order: patch writer, writer, counter, target
 * text, patch SHA. Each adjacent pair differs in one term. The order was taken
 * at 68179842962b, where `ConeBasisWitness` sorted with
 * `compareUnresolvedDotClaims` and `ExactDotMembershipWitness` sorted with
 * `compareUnresolvedClaims` (#1506 F-17).
 */
const CANONICAL: ClaimFields = [
  { patchWriter: 'bob', writer: 'alice', counter: 2, target: { kind: 'owner-closure', sets: ['edge'] }, patchSha: SHA_B, ...ABSENT },
  { patchWriter: 'bob', writer: 'alice', counter: 2, target: { kind: 'owner-closure', sets: ['edge', 'node'] }, patchSha: SHA_B, ...ABSENT },
  { patchWriter: 'bob', writer: 'alice', counter: 2, target: { kind: 'owner-closure', sets: ['node'] }, patchSha: SHA_B, ...ABSENT },
  { patchWriter: 'bob', writer: 'alice', counter: 2, target: { kind: 'set', set: 'edge' }, patchSha: SHA_B, intrinsicFinding: 'wrong-or-set', witnessedInSet: 'node' },
  { patchWriter: 'bob', writer: 'alice', counter: 2, target: { kind: 'set', set: 'node' }, patchSha: SHA_A, ...ABSENT },
  { patchWriter: 'bob', writer: 'alice', counter: 2, target: { kind: 'set', set: 'node' }, patchSha: SHA_B, intrinsicFinding: 'wrong-or-set', witnessedInSet: 'edge' },
  { patchWriter: 'bob', writer: 'alice', counter: 10, target: { kind: 'set', set: 'node' }, patchSha: SHA_A, ...ABSENT },
  { patchWriter: 'bob', writer: 'carol', counter: 1, target: { kind: 'set', set: 'node' }, patchSha: SHA_A, ...ABSENT },
  { patchWriter: 'carol', writer: 'alice', counter: 1, target: { kind: 'set', set: 'node' }, patchSha: SHA_A, ...ABSENT },
];

/** The stored bytes of `witnessOf(CANONICAL)`, taken from the codec at 68179842962b, before the claim became a class. */
const NINE_CLAIM_WITNESS_HEX = [
  'b90007646b696e6472636f6e652d62617369732d7769746e6573736d6d696e7465644d6178446f7473818265616c69636501',
  '73756e7265736f6c766564446f74436c61696d73898778286262626262626262626262626262626262626262626262626262',
  '626262626262626262626262626263626f6265616c69636502b90002646b696e646d6f776e65722d636c6f73757265647365',
  '74738164656467656d616273656e742d696e2d637574f6877828626262626262626262626262626262626262626262626262',
  '6262626262626262626262626262626263626f6265616c69636502b90002646b696e646d6f776e65722d636c6f7375726564',
  '73657473826465646765646e6f64656d616273656e742d696e2d637574f68778286262626262626262626262626262626262',
  '626262626262626262626262626262626262626262626263626f6265616c69636502b90002646b696e646d6f776e65722d63',
  '6c6f73757265647365747381646e6f64656d616273656e742d696e2d637574f6877828626262626262626262626262626262',
  '6262626262626262626262626262626262626262626262626263626f6265616c69636502b90002646b696e64637365746373',
  '657464656467656c77726f6e672d6f722d736574646e6f646587782861616161616161616161616161616161616161616161',
  '61616161616161616161616161616161616163626f6265616c69636502b90002646b696e646373657463736574646e6f6465',
  '6d616273656e742d696e2d637574f68778286262626262626262626262626262626262626262626262626262626262626262',
  '626262626262626263626f6265616c69636502b90002646b696e646373657463736574646e6f64656c77726f6e672d6f722d',
  '7365746465646765877828616161616161616161616161616161616161616161616161616161616161616161616161616161',
  '6163626f6265616c6963650ab90002646b696e646373657463736574646e6f64656d616273656e742d696e2d637574f68778',
  '286161616161616161616161616161616161616161616161616161616161616161616161616161616163626f62656361726f',
  '6c01b90002646b696e646373657463736574646e6f64656d616273656e742d696e2d637574f6877828616161616161616161',
  '61616161616161616161616161616161616161616161616161616161616161656361726f6c65616c69636501b90002646b69',
  '6e646373657463736574646e6f64656d616273656e742d696e2d637574f6781a756e736174697366696564446f7452657175',
  '6972656d656e747380781e756e7361746973666965644c616d706f7274526571756972656d656e7473806776657273696f6e',
  '01767769746e6573736564436c6f636b436f756e74657273818265616c69636501',
].join('');

/** The second claim of `CANONICAL`, with its owner-closure target given out of order. */
const UNSORTED_CLOSURE: ClaimFields[number] = {
  patchWriter: 'bob', writer: 'alice', counter: 2, target: { kind: 'owner-closure', sets: ['node', 'edge'] }, patchSha: SHA_B, ...ABSENT,
};

/** `CANONICAL` in another order, with one owner-closure target given out of order. */
function shuffled(): ClaimFields {
  const [c0, , c2, c3, c4, c5, c6, c7, c8] = CANONICAL;
  return [c8, c3, UNSORTED_CLOSURE, c6, c0, c5, c7, c2, c4].filter((claim) => claim !== undefined);
}

function witnessOf(unresolvedDotClaims: ClaimFields): ConeBasisWitness {
  return new ConeBasisWitness({
    witnessedClockCounters: new Map([['alice', 1]]),
    mintedMaxDots: new Map([['alice', 1]]),
    unresolvedDotClaims,
    unsatisfiedDotRequirements: [],
    unsatisfiedLamportRequirements: [],
  });
}

function hexOf(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

describe('the canonical order of unresolved dot claims is the same in every holder (#1506 F-17)', () => {
  const codec = new ConeWitnessCborCodec(new CborCodec());

  it('ConeBasisWitness holds shuffled claims in the canonical order', () => {
    expect(witnessOf(shuffled()).unresolvedDotClaims).toEqual(CANONICAL);
  });

  it('ExactDotMembershipWitness rebuilt from the basis witness holds the same order', () => {
    const rebuilt = reconstructExactDotMembership(witnessOf(shuffled()));

    expect(rebuilt.status).toBe('unresolved');
    expect(rebuilt.unresolvedClaims).toEqual(CANONICAL);
  });

  it('the codec stores the same bytes as before, and decodes them to the same order', () => {
    const bytes = codec.encode(witnessOf(shuffled()));

    expect(hexOf(bytes)).toBe(NINE_CLAIM_WITNESS_HEX);
    const decoded = codec.decode(bytes);
    expect(decoded.unresolvedDotClaims).toEqual(CANONICAL);
    expect(decoded.equals(witnessOf(CANONICAL))).toBe(true);
    expect(hexOf(codec.encode(decoded))).toBe(NINE_CLAIM_WITNESS_HEX);
  });
});
