import { describe, expect, it } from 'vitest';
import ConeBasisWitness from '../../../../../../src/domain/services/cone/ConeBasisWitness.ts';
import DotObservationTarget from '../../../../../../src/domain/services/cone/recovery/DotObservationTarget.ts';
import ExactDotMembershipWitness from '../../../../../../src/domain/services/cone/recovery/ExactDotMembershipWitness.ts';
import OwnerClosureDotObservationTarget from '../../../../../../src/domain/services/cone/recovery/OwnerClosureDotObservationTarget.ts';
import SetDotObservationTarget from '../../../../../../src/domain/services/cone/recovery/SetDotObservationTarget.ts';
import UnresolvedDotClaim, {
  type UnresolvedDotClaimFields,
} from '../../../../../../src/domain/services/cone/recovery/UnresolvedDotClaim.ts';
import { compareStrings } from '../../../../../../src/domain/utils/StringComparison.ts';
import ConeWitnessCborCodec from '../../../../../../src/infrastructure/adapters/ConeWitnessCborCodec.ts';
import { CborCodec } from '../../../../../../src/infrastructure/codecs/CborCodec.ts';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const CORRUPT = expect.objectContaining({ code: 'E_CONE_RECORD_CORRUPT' });

const CLAIM_FIELDS: UnresolvedDotClaimFields = {
  patchSha: SHA_B, patchWriter: 'bob', writer: 'alice', counter: 2,
  target: { kind: 'set', set: 'node' }, intrinsicFinding: 'absent-in-cut', witnessedInSet: null,
};
const WRONG_SET = { intrinsicFinding: 'wrong-or-set', witnessedInSet: 'edge' } as const;
const CLOSURE = { kind: 'owner-closure', sets: ['edge', 'node'] } as const;

function claim(overrides: Partial<UnresolvedDotClaimFields> = {}): UnresolvedDotClaim {
  return new UnresolvedDotClaim({ ...CLAIM_FIELDS, ...overrides });
}

function witnessOf(unresolvedDotClaims: readonly UnresolvedDotClaimFields[]): ConeBasisWitness {
  return new ConeBasisWitness({
    witnessedClockCounters: new Map(), mintedMaxDots: new Map(),
    unresolvedDotClaims, unsatisfiedDotRequirements: [], unsatisfiedLamportRequirements: [],
  });
}

/** Asserts that `ascending` is in strict canonical order under `compare`, in both directions. */
function expectStrictOrder<T>(ascending: readonly T[], compare: (left: T, right: T) => number): void {
  ascending.forEach((left, leftIndex) => {
    ascending.forEach((right, rightIndex) => {
      expect(Math.sign(compare(left, right))).toBe(Math.sign(leftIndex - rightIndex));
    });
  });
}

describe('dot observation targets (#1506 F-18)', () => {
  it('a set target is a frozen target that holds its OR-Set and reads both OR-Sets', () => {
    const target = new SetDotObservationTarget('node');

    expect(target).toBeInstanceOf(DotObservationTarget);
    expect({ ...target }).toEqual({ kind: 'set', set: 'node' });
    expect(Object.isFrozen(target)).toBe(true);
    expect(target.pageSets()).toEqual(['edge', 'node']);
    expect(target.otherSet()).toBe('edge');
    expect(new SetDotObservationTarget('edge').otherSet()).toBe('node');
  });

  it('an owner-closure target is a frozen target that holds its OR-Sets in canonical order and reads only them', () => {
    const target = new OwnerClosureDotObservationTarget(['node', 'edge']);

    expect(target).toBeInstanceOf(DotObservationTarget);
    expect(target).not.toBeInstanceOf(SetDotObservationTarget);
    expect({ ...target }).toEqual(CLOSURE);
    expect(Object.isFrozen(target)).toBe(true);
    expect(Object.isFrozen(target.sets)).toBe(true);
    expect(target.pageSets()).toEqual(['edge', 'node']);
    expect(new OwnerClosureDotObservationTarget(['node']).pageSets()).toEqual(['node']);
  });

  it('refuses an unknown OR-Set, an empty closure, a repeated OR-Set and a closure that is not an array', () => {
    // @ts-expect-error Exercise the runtime guard on the OR-Set.
    expect(() => new SetDotObservationTarget('bad')).toThrow(CORRUPT);
    // @ts-expect-error Exercise the runtime guard on a closure member.
    expect(() => new OwnerClosureDotObservationTarget(['node', 'bad'])).toThrow(CORRUPT);
    expect(() => new OwnerClosureDotObservationTarget([])).toThrow(CORRUPT);
    expect(() => new OwnerClosureDotObservationTarget(['node', 'node'])).toThrow(CORRUPT);
    // @ts-expect-error Exercise the runtime guard on the closure.
    expect(() => new OwnerClosureDotObservationTarget('node')).toThrow(CORRUPT);
  });

  it('has one key per distinct target, in the order that claims use', () => {
    expectStrictOrder([
      new OwnerClosureDotObservationTarget(['edge']),
      new OwnerClosureDotObservationTarget(['node', 'edge']),
      new OwnerClosureDotObservationTarget(['node']),
      new SetDotObservationTarget('edge'),
      new SetDotObservationTarget('node'),
    ].map((target) => target.key()), compareStrings);
    expect(new OwnerClosureDotObservationTarget(['node', 'edge']).key())
      .toBe(new OwnerClosureDotObservationTarget(['edge', 'node']).key());
  });
});

describe('UnresolvedDotClaim (#1506 F-18)', () => {
  it('is frozen, holds its validated fields, and holds a runtime-backed target', () => {
    const held = claim();
    const closure = claim({ target: { kind: 'owner-closure', sets: ['node', 'edge'] } });

    expect({ ...held }).toEqual(CLAIM_FIELDS);
    expect(Object.isFrozen(held)).toBe(true);
    expect(held.target).toBeInstanceOf(SetDotObservationTarget);
    expect(closure.target).toBeInstanceOf(OwnerClosureDotObservationTarget);
    expect(closure.target).toEqual(CLOSURE);
    expect(claim(WRONG_SET).witnessedInSet).toBe('edge');
  });

  it('builds an equal claim from a claim and from a held target', () => {
    const held = claim({ target: CLOSURE });

    expect(new UnresolvedDotClaim(held).compareTo(held)).toBe(0);
    expect(claim({ target: new SetDotObservationTarget('node') }).compareTo(claim())).toBe(0);
  });

  it.each([
    ['an empty patch SHA', { patchSha: '' }],
    ['an empty patch writer', { patchWriter: '' }],
    ['an empty writer', { writer: '' }],
    ['a zero counter', { counter: 0 }],
    ['a fractional counter', { counter: 1.5 }],
    ['an unsafe counter', { counter: Number.MAX_SAFE_INTEGER + 1 }],
    ['an empty owner closure', { target: { kind: 'owner-closure', sets: [] } }],
    ['a wrong-or-set finding with no witnessed OR-Set', { intrinsicFinding: 'wrong-or-set', witnessedInSet: null }],
    ['a wrong-or-set finding witnessed in the target OR-Set', { intrinsicFinding: 'wrong-or-set', witnessedInSet: 'node' }],
    ['a wrong-or-set finding on an owner closure', { ...WRONG_SET, target: CLOSURE }],
    ['an absent-in-cut finding with a witnessed OR-Set', { witnessedInSet: 'edge' }],
  ] as const)('refuses %s with E_CONE_RECORD_CORRUPT', (_name, overrides) => {
    expect(() => claim(overrides)).toThrow(CORRUPT);
  });

  it('refuses a non-string field, an unknown target kind, an unknown finding and an unknown witnessed OR-Set', () => {
    // @ts-expect-error Exercise the runtime guard on the writer.
    expect(() => claim({ writer: 7 })).toThrow(CORRUPT);
    // @ts-expect-error Exercise the runtime guard on the counter.
    expect(() => claim({ counter: '2' })).toThrow(CORRUPT);
    // @ts-expect-error Exercise the runtime guard on the target kind.
    expect(() => claim({ target: { kind: 'bogus', set: 'node' } })).toThrow(CORRUPT);
    // @ts-expect-error Exercise the runtime guard on the finding.
    expect(() => claim({ intrinsicFinding: 'bogus' })).toThrow(CORRUPT);
    // @ts-expect-error Exercise the runtime guard on the witnessed OR-Set.
    expect(() => claim({ intrinsicFinding: 'wrong-or-set', witnessedInSet: 'bad' })).toThrow(CORRUPT);
  });

  it('orders by patch writer, writer, counter, target key, patch SHA, then finding', () => {
    expectStrictOrder([
      claim({ target: { kind: 'owner-closure', sets: ['edge'] } }),
      claim({ target: CLOSURE }),
      claim({ target: { kind: 'owner-closure', sets: ['node'] } }),
      claim({ target: { kind: 'set', set: 'edge' } }),
      claim({ patchSha: SHA_A }),
      claim(),
      claim(WRONG_SET),
      claim({ counter: 10, patchSha: SHA_A }),
      claim({ writer: 'carol', counter: 1, patchSha: SHA_A }),
      claim({ patchWriter: 'carol', counter: 1, patchSha: SHA_A }),
    ], (left, right) => left.compareTo(right));
  });

  it('has one identity key per observation, which the finding does not change, with no ambiguity between adjacent fields', () => {
    expect(claim().identityKey()).toBe(claim().identityKey());
    expect(claim(WRONG_SET).identityKey()).toBe(claim().identityKey());
    const keys = [
      claim(), claim({ patchSha: SHA_A }), claim({ patchWriter: 'carol' }), claim({ writer: 'carol' }), claim({ counter: 3 }),
      claim({ target: { kind: 'set', set: 'edge' } }), claim({ target: CLOSURE }),
      claim({ patchSha: 'ab', patchWriter: 'c' }), claim({ patchSha: 'a', patchWriter: 'bc' }),
    ].map((held) => held.identityKey());

    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('claims are runtime-backed wherever a witness holds them (#1506 F-18)', () => {
  const codec = new ConeWitnessCborCodec(new CborCodec());
  const wrongSet: UnresolvedDotClaimFields = { ...CLAIM_FIELDS, ...WRONG_SET };
  const closure: UnresolvedDotClaimFields = { ...CLAIM_FIELDS, counter: 1, target: CLOSURE };
  const fields = [wrongSet, closure];

  it('ConeBasisWitness builds its claims from plain fields and from claims, and compares them in every field', () => {
    const witness = witnessOf(fields);
    const rebuilt = witnessOf(witness.unresolvedDotClaims);

    for (const held of [witness, rebuilt]) {
      expect(held.unresolvedDotClaims.map((item) => item instanceof UnresolvedDotClaim)).toEqual([true, true]);
      expect(held.unresolvedDotClaims.map((item) => item.counter)).toEqual([1, 2]);
    }
    expect(Object.isFrozen(witness.unresolvedDotClaims)).toBe(true);
    expect(rebuilt.equals(witness)).toBe(true);
    expect(witnessOf([CLAIM_FIELDS, closure]).equals(witness)).toBe(false);
    expect(witnessOf([wrongSet]).equals(witness)).toBe(false);
  });

  it('ConeBasisWitness refuses two claims with one identity', () => {
    expect(() => witnessOf([CLAIM_FIELDS, wrongSet])).toThrow(CORRUPT);
  });

  it('ExactDotMembershipWitness holds persisted claims in the canonical order and refuses a claim that is not an UnresolvedDotClaim', () => {
    const later = claim();
    const earlier = claim({ counter: 1 });

    const witness = ExactDotMembershipWitness.fromPersistedClaims([later, earlier]);

    expect(witness.status).toBe('unresolved');
    expect(witness.unresolvedClaims).toEqual([earlier, later]);
    expect(witness.unresolvedClaims.every((item) => item instanceof UnresolvedDotClaim)).toBe(true);
    // @ts-expect-error Exercise the runtime guard on a claim.
    expect(() => ExactDotMembershipWitness.fromPersistedClaims([CLAIM_FIELDS])).toThrow(CORRUPT);
  });

  it('the codec decodes claims, and refuses stored claims that are out of order', () => {
    const decoded = codec.decode(codec.encode(witnessOf(fields)));

    expect(decoded.unresolvedDotClaims.every((item) => item instanceof UnresolvedDotClaim)).toBe(true);
    expect(decoded.unresolvedDotClaims.map((item) => item.target instanceof DotObservationTarget)).toEqual([true, true]);
    expect(decoded.equals(witnessOf(fields))).toBe(true);

    const cbor = new CborCodec();
    const wire = cbor.decode<{ unresolvedDotClaims: object[] }>(codec.encode(witnessOf(fields)));
    const swapped = cbor.encode({ ...wire, unresolvedDotClaims: [...wire.unresolvedDotClaims].reverse() });
    expect(() => codec.decode(swapped)).toThrow(expect.objectContaining({
      code: 'E_CONE_RECORD_CORRUPT', context: { field: 'unresolvedDotClaims', index: 1 },
    }));
  });
});
