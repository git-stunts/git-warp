import { describe, expect, it } from 'vitest';
import ConeBasisWitness from '../../../../../../src/domain/services/cone/ConeBasisWitness.ts';
import ConeFrontier from '../../../../../../src/domain/services/cone/ConeFrontier.ts';
import CausalClosureWitness from '../../../../../../src/domain/services/cone/recovery/CausalClosureWitness.ts';
import PersistedCausalRequirement from '../../../../../../src/domain/services/cone/recovery/PersistedCausalRequirement.ts';
import PersistedDotRequirement, {
  type PersistedDotRequirementFields,
} from '../../../../../../src/domain/services/cone/recovery/PersistedDotRequirement.ts';
import PersistedLamportRequirement, {
  type PersistedLamportRequirementFields,
} from '../../../../../../src/domain/services/cone/recovery/PersistedLamportRequirement.ts';
import ConeWitnessCborCodec from '../../../../../../src/infrastructure/adapters/ConeWitnessCborCodec.ts';
import { CborCodec } from '../../../../../../src/infrastructure/codecs/CborCodec.ts';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const CORRUPT = expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' });

/** The stored bytes of `tornWitness()`, taken from the codec before the rows became classes (#1506 F-15). */
const TORN_WITNESS_HEX = [
  'b90007646b696e6472636f6e652d62617369732d7769746e6573736d6d696e7465644d6178446f7473828265616c69636502',
  '8263626f620373756e7265736f6c766564446f74436c61696d73818778286161616161616161616161616161616161616161',
  '6161616161616161616161616161616161616161646461766563626f6203b90002646b696e646d6f776e65722d636c6f7375',
  '72656473657473826465646765646e6f64656d616273656e742d696e2d637574f6781a756e736174697366696564446f7452',
  '6571756972656d656e7473828565616c6963650563646f747828626262626262626262626262626262626262626262626262',
  '6262626262626262626262626262626263626f6285646461766502706c65676163792d77617465726d61726b782861616161',
  '616161616161616161616161616161616161616161616161616161616161616161616161656361726f6c781e756e73617469',
  '73666965644c616d706f7274526571756972656d656e7473818465616c696365077828626262626262626262626262626262',
  '6262626262626262626262626262626262626262626262626263626f626776657273696f6e01767769746e6573736564436c',
  '6f636b436f756e74657273828265616c696365028263626f6204',
].join('');

const DOT_FIELDS: PersistedDotRequirementFields = {
  writer: 'alice', required: 5, clockKind: 'dot', patchSha: SHA_B, patchWriter: 'bob',
};
const LAMPORT_FIELDS: PersistedLamportRequirementFields = {
  writer: 'alice', required: 7, patchSha: SHA_B, patchWriter: 'bob',
};

function dot(overrides: Partial<PersistedDotRequirementFields> = {}): PersistedDotRequirement {
  return new PersistedDotRequirement({ ...DOT_FIELDS, ...overrides });
}

function lamport(overrides: Partial<PersistedLamportRequirementFields> = {}): PersistedLamportRequirement {
  return new PersistedLamportRequirement({ ...LAMPORT_FIELDS, ...overrides });
}

function tornWitness(): ConeBasisWitness {
  return new ConeBasisWitness({
    witnessedClockCounters: new Map([['bob', 4], ['alice', 2]]),
    mintedMaxDots: new Map([['bob', 3], ['alice', 2]]),
    unresolvedDotClaims: [{
      patchSha: SHA_A, patchWriter: 'dave', writer: 'bob', counter: 3,
      target: { kind: 'owner-closure', sets: ['edge', 'node'] }, intrinsicFinding: 'absent-in-cut', witnessedInSet: null,
    }],
    unsatisfiedDotRequirements: [
      { ...DOT_FIELDS, writer: 'dave', required: 2, clockKind: 'legacy-watermark', patchSha: SHA_A, patchWriter: 'carol' },
      DOT_FIELDS,
    ],
    unsatisfiedLamportRequirements: [LAMPORT_FIELDS],
  });
}

function hexOf(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Asserts that `ascending` is in strict canonical order under `compare`, in both directions. */
function expectStrictOrder<T>(ascending: readonly T[], compare: (left: T, right: T) => number): void {
  ascending.forEach((left, leftIndex) => {
    ascending.forEach((right, rightIndex) => {
      expect(Math.sign(compare(left, right))).toBe(Math.sign(leftIndex - rightIndex));
    });
  });
}

describe('PersistedDotRequirement (#1506 F-15)', () => {
  it('is a frozen causal requirement that holds its validated fields', () => {
    const row = dot();

    expect(row).toBeInstanceOf(PersistedCausalRequirement);
    expect(row).not.toBeInstanceOf(PersistedLamportRequirement);
    expect({ ...row }).toEqual(DOT_FIELDS);
    expect(Object.isFrozen(row)).toBe(true);
  });

  it.each([
    ['an empty writer', { writer: '' }],
    ['a zero requirement', { required: 0 }],
    ['a fractional requirement', { required: 1.5 }],
    ['an unsafe requirement', { required: Number.MAX_SAFE_INTEGER + 1 }],
    ['an empty patch SHA', { patchSha: '' }],
    ['an empty patch writer', { patchWriter: '' }],
  ])('refuses %s with E_CONE_RECORD_CORRUPT', (_name, overrides) => {
    expect(() => dot(overrides)).toThrow(CORRUPT);
  });

  it('refuses a non-string field and an unknown clock kind with E_CONE_RECORD_CORRUPT', () => {
    // @ts-expect-error Exercise the runtime guard on the writer.
    expect(() => dot({ writer: 7 })).toThrow(CORRUPT);
    // @ts-expect-error Exercise the runtime guard on the requirement.
    expect(() => dot({ required: '5' })).toThrow(CORRUPT);
    // @ts-expect-error Exercise the runtime guard on the clock kind.
    expect(() => dot({ clockKind: 'bogus' })).toThrow(CORRUPT);
  });

  it('orders by writer, requirement, clock kind, patch writer, then patch SHA', () => {
    expectStrictOrder([
      dot({ writer: 'alice', required: 2, clockKind: 'dot', patchWriter: 'bob', patchSha: SHA_A }),
      dot({ writer: 'alice', required: 2, clockKind: 'dot', patchWriter: 'bob', patchSha: SHA_B }),
      dot({ writer: 'alice', required: 2, clockKind: 'dot', patchWriter: 'carol', patchSha: SHA_A }),
      dot({ writer: 'alice', required: 2, clockKind: 'legacy-watermark', patchWriter: 'bob', patchSha: SHA_A }),
      dot({ writer: 'alice', required: 10, clockKind: 'dot', patchWriter: 'bob', patchSha: SHA_A }),
      dot({ writer: 'bob', required: 1, clockKind: 'dot', patchWriter: 'bob', patchSha: SHA_A }),
    ], (left, right) => left.compareTo(right));
  });

  it('has one identity key per distinct row, with no ambiguity between adjacent fields', () => {
    expect(dot().identityKey()).toBe(dot().identityKey());
    const keys = [
      dot(), dot({ writer: 'bob' }), dot({ required: 6 }), dot({ clockKind: 'legacy-watermark' }),
      dot({ patchSha: SHA_A }), dot({ patchWriter: 'carol' }),
      dot({ patchSha: 'ab', patchWriter: 'c' }), dot({ patchSha: 'a', patchWriter: 'bc' }),
    ].map((row) => row.identityKey());

    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('PersistedLamportRequirement (#1506 F-15)', () => {
  it('is a frozen causal requirement that holds its validated fields', () => {
    const row = lamport();

    expect(row).toBeInstanceOf(PersistedCausalRequirement);
    expect(row).not.toBeInstanceOf(PersistedDotRequirement);
    expect({ ...row }).toEqual(LAMPORT_FIELDS);
    expect(Object.isFrozen(row)).toBe(true);
  });

  it.each([
    ['an empty writer', { writer: '' }],
    ['a zero requirement', { required: 0 }],
    ['an empty patch SHA', { patchSha: '' }],
    ['an empty patch writer', { patchWriter: '' }],
  ])('refuses %s with E_CONE_RECORD_CORRUPT', (_name, overrides) => {
    expect(() => lamport(overrides)).toThrow(CORRUPT);
  });

  it('orders by writer, requirement, patch writer, then patch SHA', () => {
    expectStrictOrder([
      lamport({ writer: 'alice', required: 2, patchWriter: 'bob', patchSha: SHA_A }),
      lamport({ writer: 'alice', required: 2, patchWriter: 'bob', patchSha: SHA_B }),
      lamport({ writer: 'alice', required: 2, patchWriter: 'carol', patchSha: SHA_A }),
      lamport({ writer: 'alice', required: 10, patchWriter: 'bob', patchSha: SHA_A }),
      lamport({ writer: 'bob', required: 1, patchWriter: 'bob', patchSha: SHA_A }),
    ], (left, right) => left.compareTo(right));
  });

  it('has one identity key per distinct row, with no ambiguity between adjacent fields', () => {
    expect(lamport().identityKey()).toBe(lamport().identityKey());
    const keys = [
      lamport(), lamport({ writer: 'bob' }), lamport({ required: 8 }), lamport({ patchSha: SHA_A }),
      lamport({ patchWriter: 'carol' }),
      lamport({ patchSha: 'ab', patchWriter: 'c' }), lamport({ patchSha: 'a', patchWriter: 'bc' }),
    ].map((row) => row.identityKey());

    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('requirement rows are runtime-backed wherever a witness holds them (#1506 F-15)', () => {
  const codec = new ConeWitnessCborCodec(new CborCodec());

  it('ConeBasisWitness builds its rows from plain fields and from rows', () => {
    const witness = tornWitness();
    const rebuilt = new ConeBasisWitness({
      witnessedClockCounters: witness.witnessedClockCounters,
      mintedMaxDots: witness.mintedMaxDots,
      unresolvedDotClaims: witness.unresolvedDotClaims,
      unsatisfiedDotRequirements: witness.unsatisfiedDotRequirements,
      unsatisfiedLamportRequirements: witness.unsatisfiedLamportRequirements,
    });

    for (const held of [witness, rebuilt]) {
      expect(held.unsatisfiedDotRequirements.map((row) => row instanceof PersistedDotRequirement)).toEqual([true, true]);
      expect(held.unsatisfiedLamportRequirements.map((row) => row instanceof PersistedLamportRequirement)).toEqual([true]);
    }
    expect(witness.unsatisfiedDotRequirements.map((row) => row.writer)).toEqual(['alice', 'dave']);
    expect(rebuilt.equals(witness)).toBe(true);
  });

  it('CausalClosureWitness rebuilt from a basis witness reports its unsatisfied requirements as rows', () => {
    const witness = tornWitness();
    const frontier = ConeFrontier.empty();

    const closure = CausalClosureWitness.fromPersistedSummary(witness, frontier);

    const dots = closure.unsatisfiedDotRequirements();
    const lamports = closure.unsatisfiedLamportRequirements(frontier);
    expect(dots.every((row) => row instanceof PersistedDotRequirement)).toBe(true);
    expect(lamports.every((row) => row instanceof PersistedLamportRequirement)).toBe(true);
    expect(dots).toEqual(witness.unsatisfiedDotRequirements);
    expect(lamports).toEqual(witness.unsatisfiedLamportRequirements);
  });

  it('CausalClosureWitness.fromPersistedSummary refuses a summary that is not a ConeBasisWitness', () => {
    const { witnessedClockCounters, mintedMaxDots, unsatisfiedDotRequirements, unsatisfiedLamportRequirements } = tornWitness();
    const shape = { witnessedClockCounters, mintedMaxDots, unsatisfiedDotRequirements, unsatisfiedLamportRequirements };

    // @ts-expect-error Exercise the runtime guard on the summary.
    expect(() => CausalClosureWitness.fromPersistedSummary(shape, ConeFrontier.empty())).toThrow(CORRUPT);
  });

  it('the codec stores the same bytes as before and decodes rows', () => {
    const bytes = codec.encode(tornWitness());

    expect(hexOf(bytes)).toBe(TORN_WITNESS_HEX);
    const decoded = codec.decode(bytes);
    expect(decoded.unsatisfiedDotRequirements.every((row) => row instanceof PersistedDotRequirement)).toBe(true);
    expect(decoded.unsatisfiedLamportRequirements.every((row) => row instanceof PersistedLamportRequirement)).toBe(true);
    expect(decoded.equals(tornWitness())).toBe(true);
    expect(hexOf(codec.encode(decoded))).toBe(TORN_WITNESS_HEX);
  });
});
