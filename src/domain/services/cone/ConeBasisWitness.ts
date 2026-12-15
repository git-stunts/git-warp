import ConeRecordError from '../../errors/ConeRecordError.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type { ConeDotSet } from './ConeRecordKey.ts';
import type {
  DotRequirementClockKind,
  PersistedDotRequirement,
  PersistedLamportRequirement,
} from './recovery/CausalClosureWitness.ts';
import type {
  DotObservationTarget,
  UnresolvedDotClaim,
  UnresolvedDotIntrinsicFinding,
} from './recovery/ExactDotMembershipWitness.ts';

export type { DotRequirementClockKind, PersistedDotRequirement, PersistedLamportRequirement };

/** Construction fields for an immutable whole-basis witness summary (#1501). */
export type ConeBasisWitnessFields = Readonly<{
  readonly witnessedClockCounters: ReadonlyMap<string, number>;
  readonly mintedMaxDots: ReadonlyMap<string, number>;
  readonly unresolvedDotClaims: readonly UnresolvedDotClaim[];
  readonly unsatisfiedDotRequirements: readonly PersistedDotRequirement[];
  readonly unsatisfiedLamportRequirements: readonly PersistedLamportRequirement[];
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
        fields.unresolvedDotClaims.map(normalizeClaim).sort(compareUnresolvedDotClaims),
        claimIdentityKey,
        'unresolvedDotClaims',
      ),
    );
    this.unsatisfiedDotRequirements = Object.freeze(
      requireUniqueSorted(
        fields.unsatisfiedDotRequirements.map(normalizeDotRequirement).sort(comparePersistedDotRequirements),
        dotRequirementKey,
        'unsatisfiedDotRequirements',
      ),
    );
    this.unsatisfiedLamportRequirements = Object.freeze(
      requireUniqueSorted(
        fields.unsatisfiedLamportRequirements.map(normalizeLamportRequirement).sort(comparePersistedLamportRequirements),
        lamportRequirementKey,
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

/** Canonical ordering over unresolved dot claims for deterministic persistence (#1501). */
export function compareUnresolvedDotClaims(left: UnresolvedDotClaim, right: UnresolvedDotClaim): number {
  return compareClaimCore(left, right)
    || compareStrings(left.intrinsicFinding, right.intrinsicFinding)
    || compareStrings(left.witnessedInSet ?? '', right.witnessedInSet ?? '');
}

function compareClaimCore(left: UnresolvedDotClaim, right: UnresolvedDotClaim): number {
  return compareStrings(left.patchWriter, right.patchWriter)
    || compareStrings(left.writer, right.writer)
    || (left.counter - right.counter)
    || compareStrings(targetSortKey(left.target), targetSortKey(right.target))
    || compareStrings(left.patchSha, right.patchSha);
}

/** Canonical ordering over persisted unsatisfied dot requirements (#1501). */
export function comparePersistedDotRequirements(left: PersistedDotRequirement, right: PersistedDotRequirement): number {
  return compareStrings(left.writer, right.writer) || (left.required - right.required)
    || compareStrings(left.clockKind, right.clockKind) || compareStrings(left.patchWriter, right.patchWriter)
    || compareStrings(left.patchSha, right.patchSha);
}

/** Canonical ordering over persisted unsatisfied Lamport requirements (#1501). */
export function comparePersistedLamportRequirements(left: PersistedLamportRequirement, right: PersistedLamportRequirement): number {
  return compareStrings(left.writer, right.writer) || (left.required - right.required)
    || compareStrings(left.patchWriter, right.patchWriter) || compareStrings(left.patchSha, right.patchSha);
}

function targetSortKey(target: DotObservationTarget): string {
  return target.kind === 'set' ? `set:${target.set}` : `closure:${target.sets.join(',')}`;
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

function normalizeClaim(claim: UnresolvedDotClaim): UnresolvedDotClaim {
  requireNonEmptyString(claim.patchSha, 'unresolvedDotClaim.patchSha');
  requireNonEmptyString(claim.patchWriter, 'unresolvedDotClaim.patchWriter');
  requireNonEmptyString(claim.writer, 'unresolvedDotClaim.writer');
  requirePositiveInt(claim.counter, 'unresolvedDotClaim.counter');
  const target = normalizeTarget(claim.target);
  const intrinsicFinding = requireIntrinsicFinding(claim.intrinsicFinding);
  const witnessedInSet = normalizeWitnessedInSet(intrinsicFinding, target, claim.witnessedInSet);
  return Object.freeze({
    patchSha: claim.patchSha,
    patchWriter: claim.patchWriter,
    writer: claim.writer,
    counter: claim.counter,
    target,
    intrinsicFinding,
    witnessedInSet,
  });
}

function normalizeTarget(target: DotObservationTarget): DotObservationTarget {
  if (target.kind === 'set') {
    return Object.freeze({ kind: 'set', set: requireDotSet(target.set, 'target.set') });
  }
  if (target.kind === 'owner-closure') {
    return Object.freeze({ kind: 'owner-closure', sets: normalizeOwnerClosureSets(target.sets) });
  }
  throw corrupt('ConeBasisWitness has an invalid DotObservationTarget kind');
}

function normalizeOwnerClosureSets(rawSets: readonly ConeDotSet[]): readonly ConeDotSet[] {
  requireArray(rawSets, 'target.sets');
  const seen = new Set<ConeDotSet>();
  for (const entry of rawSets) {
    const set = requireDotSet(entry, 'target.sets[]');
    if (seen.has(set)) { throw corrupt('ConeBasisWitness owner-closure target contains duplicate OR-Set'); }
    seen.add(set);
  }
  if (seen.size === 0) {
    throw corrupt('ConeBasisWitness owner-closure target requires at least one OR-Set');
  }
  return Object.freeze([...seen].sort(compareStrings));
}

function normalizeWitnessedInSet(
  finding: UnresolvedDotIntrinsicFinding,
  target: DotObservationTarget,
  value: ConeDotSet | null,
): ConeDotSet | null {
  if (finding === 'wrong-or-set') {
    return requireWrongOrSetWitness(target, value);
  }
  if (value !== null) {
    throw corrupt('ConeBasisWitness absent-in-cut claim must have null witnessedInSet');
  }
  return null;
}

function requireWrongOrSetWitness(target: DotObservationTarget, value: ConeDotSet | null): ConeDotSet {
  if (target.kind !== 'set') {
    throw corrupt('ConeBasisWitness wrong-or-set claim requires a single-set target');
  }
  if (value === null) {
    throw corrupt('ConeBasisWitness wrong-or-set claim requires witnessedInSet');
  }
  const witnessed = requireDotSet(value, 'witnessedInSet');
  if (witnessed === target.set) {
    throw corrupt('ConeBasisWitness wrong-or-set witnessedInSet must differ from target.set');
  }
  return witnessed;
}

function normalizeDotRequirement(req: PersistedDotRequirement): PersistedDotRequirement {
  requireNonEmptyString(req.writer, 'dotRequirement.writer');
  requirePositiveInt(req.required, 'dotRequirement.required');
  requireNonEmptyString(req.patchSha, 'dotRequirement.patchSha');
  requireNonEmptyString(req.patchWriter, 'dotRequirement.patchWriter');
  const clockKind = requireClockKind(req.clockKind);
  return Object.freeze({
    writer: req.writer, required: req.required, clockKind, patchSha: req.patchSha, patchWriter: req.patchWriter,
  });
}

function normalizeLamportRequirement(req: PersistedLamportRequirement): PersistedLamportRequirement {
  requireNonEmptyString(req.writer, 'lamportRequirement.writer');
  requirePositiveInt(req.required, 'lamportRequirement.required');
  requireNonEmptyString(req.patchSha, 'lamportRequirement.patchSha');
  requireNonEmptyString(req.patchWriter, 'lamportRequirement.patchWriter');
  return Object.freeze({
    writer: req.writer, required: req.required, patchSha: req.patchSha, patchWriter: req.patchWriter,
  });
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

function requireDotSet(value: ConeDotSet, field: string): ConeDotSet {
  if (value !== 'node' && value !== 'edge') { throw corrupt(`ConeBasisWitness.${field} must be 'node' or 'edge'`); }
  return value;
}

function requireIntrinsicFinding(value: UnresolvedDotIntrinsicFinding): UnresolvedDotIntrinsicFinding {
  if (value !== 'absent-in-cut' && value !== 'wrong-or-set') {
    throw corrupt('ConeBasisWitness.intrinsicFinding must be absent-in-cut or wrong-or-set');
  }
  return value;
}

function requireClockKind(value: DotRequirementClockKind): DotRequirementClockKind {
  if (value !== 'dot' && value !== 'legacy-watermark') {
    throw corrupt('ConeBasisWitness.clockKind must be dot or legacy-watermark');
  }
  return value;
}

function corrupt(message: string): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT' });
}

function witnessWatermarksEqual(left: ConeBasisWitness, right: ConeBasisWitness): boolean {
  return mapsEqual(left.witnessedClockCounters, right.witnessedClockCounters)
    && mapsEqual(left.mintedMaxDots, right.mintedMaxDots);
}

function witnessPendingEqual(left: ConeBasisWitness, right: ConeBasisWitness): boolean {
  return arraysEqualByKey(left.unresolvedDotClaims, right.unresolvedDotClaims, claimKey)
    && arraysEqualByKey(left.unsatisfiedDotRequirements, right.unsatisfiedDotRequirements, dotRequirementKey)
    && arraysEqualByKey(left.unsatisfiedLamportRequirements, right.unsatisfiedLamportRequirements, lamportRequirementKey);
}

function mapsEqual(left: ReadonlyMap<string, number>, right: ReadonlyMap<string, number>): boolean {
  if (left.size !== right.size) { return false; }
  for (const [key, value] of left) { if (right.get(key) !== value) { return false; } }
  return true;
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

function claimIdentityKey(claim: UnresolvedDotClaim): string {
  return [
    claim.patchSha, claim.patchWriter, claim.writer, String(claim.counter), targetSortKey(claim.target),
  ].map(encodePart).join('');
}

function claimKey(claim: UnresolvedDotClaim): string {
  const target = claim.target.kind === 'set'
    ? `set:${claim.target.set}`
    : `owner-closure:${claim.target.sets.join(',')}`;
  return [
    claim.patchSha, claim.patchWriter, claim.writer, String(claim.counter),
    target, claim.intrinsicFinding, claim.witnessedInSet ?? '',
  ].map(encodePart).join('');
}

function dotRequirementKey(req: PersistedDotRequirement): string {
  return [req.writer, String(req.required), req.clockKind, req.patchSha, req.patchWriter].map(encodePart).join('');
}

function lamportRequirementKey(req: PersistedLamportRequirement): string {
  return [req.writer, String(req.required), req.patchSha, req.patchWriter].map(encodePart).join('');
}
