import ConeRecordError from '../../errors/ConeRecordError.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type PersistedCausalRequirement from './recovery/PersistedCausalRequirement.ts';
import PersistedDotRequirement, { type PersistedDotRequirementFields } from './recovery/PersistedDotRequirement.ts';
import PersistedLamportRequirement, { type PersistedLamportRequirementFields } from './recovery/PersistedLamportRequirement.ts';
import UnresolvedDotClaim, { type UnresolvedDotClaimFields } from './recovery/UnresolvedDotClaim.ts';

/** Construction fields for an immutable whole-basis witness summary (#1501). */
export type ConeBasisWitnessFields = Readonly<{
  readonly witnessedClockCounters: ReadonlyMap<string, number>;
  readonly mintedMaxDots: ReadonlyMap<string, number>;
  readonly unresolvedDotClaims: readonly UnresolvedDotClaimFields[];
  readonly unsatisfiedDotRequirements: readonly PersistedDotRequirementFields[];
  readonly unsatisfiedLamportRequirements: readonly PersistedLamportRequirementFields[];
}>;

/**
 * Immutable, canonically ordered `[0..H]` whole-basis witness summary persisted
 * alongside every Layout-8 cone basis tree (#1501).
 *
 * Clean, causally closed histories store only `O(writers)` clock/dot watermarks
 * with empty unresolved/unsatisfied lists, allowing cold-start reads to verify
 * whole-basis soundness in `O(1)` without replaying `[0..H]`.
 */
export default class ConeBasisWitness {
  readonly witnessedClockCounters: ReadonlyMap<string, number>;
  readonly mintedMaxDots: ReadonlyMap<string, number>;
  readonly unresolvedDotClaims: readonly UnresolvedDotClaim[];
  readonly unsatisfiedDotRequirements: readonly PersistedDotRequirement[];
  readonly unsatisfiedLamportRequirements: readonly PersistedLamportRequirement[];

  constructor(fields: ConeBasisWitnessFields) {
    this.witnessedClockCounters = normalizeCounterMap(fields.witnessedClockCounters, 'witnessedClockCounters');
    this.mintedMaxDots = normalizeCounterMap(fields.mintedMaxDots, 'mintedMaxDots');
    requireArray(fields.unresolvedDotClaims, 'unresolvedDotClaims');
    requireArray(fields.unsatisfiedDotRequirements, 'unsatisfiedDotRequirements');
    requireArray(fields.unsatisfiedLamportRequirements, 'unsatisfiedLamportRequirements');
    this.unresolvedDotClaims = Object.freeze(
      requireUniqueSorted(
        fields.unresolvedDotClaims.map((claim) => new UnresolvedDotClaim(claim)).sort((left, right) => left.compareTo(right)),
        (claim) => claim.identityKey(),
        'unresolvedDotClaims',
      ),
    );
    this.unsatisfiedDotRequirements = Object.freeze(
      requireUniqueSorted(
        fields.unsatisfiedDotRequirements.map((row) => new PersistedDotRequirement(row)).sort((left, right) => left.compareTo(right)),
        requirementKey,
        'unsatisfiedDotRequirements',
      ),
    );
    this.unsatisfiedLamportRequirements = Object.freeze(
      requireUniqueSorted(
        fields.unsatisfiedLamportRequirements.map((row) => new PersistedLamportRequirement(row)).sort((left, right) => left.compareTo(right)),
        requirementKey,
        'unsatisfiedLamportRequirements',
      ),
    );
    Object.freeze(this);
  }

  /** The witness of an empty basis that has folded nothing. */
  static empty(): ConeBasisWitness {
    return new ConeBasisWitness({
      witnessedClockCounters: new Map(), mintedMaxDots: new Map(),
      unresolvedDotClaims: [], unsatisfiedDotRequirements: [], unsatisfiedLamportRequirements: [],
    });
  }

  /** Deep structural equality across all five canonical witness fields. */
  equals(other: ConeBasisWitness): boolean {
    return other instanceof ConeBasisWitness
      && witnessWatermarksEqual(this, other)
      && witnessPendingEqual(this, other);
  }
}

function normalizeCounterMap(source: ReadonlyMap<string, number>, field: string): ReadonlyMap<string, number> {
  if (!(source instanceof Map)) {
    throw corrupt(`ConeBasisWitness.${field} must be a Map`);
  }
  const entries: Array<readonly [string, number]> = [];
  for (const [writer, counter] of source) {
    requireNonEmptyString(writer, `${field} writer`);
    requirePositiveInt(counter, `${field} counter`);
    entries.push([writer, counter]);
  }
  entries.sort(([left], [right]) => compareStrings(left, right));
  return new Map(entries);
}

function requireArray<T>(value: readonly T[], field: string): void {
  if (!Array.isArray(value)) { throw corrupt(`ConeBasisWitness.${field} must be an array`); }
}

function requireNonEmptyString(value: string, field: string): void {
  if (typeof value !== 'string' || value.length === 0) { throw corrupt(`ConeBasisWitness.${field} must be a non-empty string`); }
}

function requirePositiveInt(value: number, field: string): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw corrupt(`ConeBasisWitness.${field} must be a positive safe integer`);
  }
}

function corrupt(message: string): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT' });
}

function witnessWatermarksEqual(left: ConeBasisWitness, right: ConeBasisWitness): boolean {
  return mapsEqual(left.witnessedClockCounters, right.witnessedClockCounters)
    && mapsEqual(left.mintedMaxDots, right.mintedMaxDots);
}

function witnessPendingEqual(left: ConeBasisWitness, right: ConeBasisWitness): boolean {
  return claimsEqual(left.unresolvedDotClaims, right.unresolvedDotClaims)
    && arraysEqualByKey(left.unsatisfiedDotRequirements, right.unsatisfiedDotRequirements, requirementKey)
    && arraysEqualByKey(left.unsatisfiedLamportRequirements, right.unsatisfiedLamportRequirements, requirementKey);
}

function mapsEqual(left: ReadonlyMap<string, number>, right: ReadonlyMap<string, number>): boolean {
  if (left.size !== right.size) { return false; }
  for (const [key, value] of left) { if (right.get(key) !== value) { return false; } }
  return true;
}

/** True when both lists hold equal claims in the same order: `compareTo` is 0 only for claims equal in every field. */
function claimsEqual(left: readonly UnresolvedDotClaim[], right: readonly UnresolvedDotClaim[]): boolean {
  return left.length === right.length && left.every((claim, index) => right[index]?.compareTo(claim) === 0);
}

function arraysEqualByKey<T>(left: readonly T[], right: readonly T[], keyOf: (item: T) => string): boolean {
  return left.length === right.length
    && left.map((item) => encodePart(keyOf(item))).join('') === right.map((item) => encodePart(keyOf(item))).join('');
}

function encodePart(value: string): string {
  return `${String(value.length)}:${value}`;
}

function requireUniqueSorted<T>(items: readonly T[], keyOf: (item: T) => string, field: string): readonly T[] {
  const seen = new Set<string>();
  for (const item of items) {
    const key = keyOf(item);
    if (seen.has(key)) { throw corrupt(`ConeBasisWitness.${field} contains duplicate entry`); }
    seen.add(key);
  }
  return items;
}

function requirementKey(row: PersistedCausalRequirement): string {
  return row.identityKey();
}

/**
 * The claim order as `ConeBasisWitness` had it before `UnresolvedDotClaim`
 * owned the order (#1506 F-17). No source calls it: the witness and the codec
 * ask `UnresolvedDotClaim.compareTo`. It stays only because
 * `ConeBasisWitness.test.ts` asserts on it with a claim that the class refuses;
 * deleting it needs a ruling on that assertion.
 */
export function compareUnresolvedDotClaims(left: UnresolvedDotClaimFields, right: UnresolvedDotClaimFields): number {
  return compareFieldsCore(left, right)
    || compareStrings(left.intrinsicFinding, right.intrinsicFinding)
    || compareStrings(left.witnessedInSet ?? '', right.witnessedInSet ?? '');
}

function compareFieldsCore(left: UnresolvedDotClaimFields, right: UnresolvedDotClaimFields): number {
  return compareStrings(left.patchWriter, right.patchWriter)
    || compareStrings(left.writer, right.writer)
    || (left.counter - right.counter)
    || compareStrings(fieldsTargetText(left), fieldsTargetText(right))
    || compareStrings(left.patchSha, right.patchSha);
}

function fieldsTargetText({ target }: UnresolvedDotClaimFields): string {
  return target.kind === 'set' ? `set:${target.set}` : `closure:${target.sets.join(',')}`;
}
