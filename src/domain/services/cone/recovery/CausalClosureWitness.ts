import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import VersionVector from '../../../crdt/VersionVector.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import EdgeAdd from '../../../types/ops/EdgeAdd.ts';
import NodeAdd from '../../../types/ops/NodeAdd.ts';
import ReferenceAttach from '../../../types/ops/ReferenceAttach.ts';
import type { PatchOp } from '../../../types/ops/unions.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import {
  comparePersistedDotRequirements,
  comparePersistedLamportRequirements,
} from '../ConeBasisWitness.ts';
import ConeFrontier from '../ConeFrontier.ts';

/** Obstruction code raised when a derivation's causal envelope has an unsatisfied dependency. */
export const E_DERIVATION_CAUSAL_GAP = 'E_DERIVATION_CAUSAL_GAP';

/** Obstruction code raised when a derivation has no genesis-to-frontier causal closure witness. */
export const E_DERIVATION_CAUSAL_UNWITNESSED = 'E_DERIVATION_CAUSAL_UNWITNESSED';

/** Which causal clock dimension failed closure: dot counters or Lamport clocks. */
export type CausalGapDimension = 'dot' | 'lamport';

/** Closure status of a derivation's genesis-to-frontier causal envelope. */
export type CausalClosureStatus = 'closed' | 'torn-causal-gap' | 'unwitnessed';

/** One unsatisfied causal dependency detected in a derivation's folded history. */
export type CausalGap = Readonly<{
  readonly patchSha: string;
  readonly patchWriter: string;
  readonly writer: string;
  readonly dimension: CausalGapDimension;
  readonly required: number;
  readonly covered: number;
}>;

/** Highest required counter/clock for a writer along with the patch that declared it. */
export type CausalRequirement = Readonly<{
  readonly patchSha: string;
  readonly patchWriter: string;
  readonly required: number;
}>;

export type DotRequirementClockKind = 'dot' | 'legacy-watermark';

/** Unsatisfied dot-clock requirement retained in persisted basis witness metadata (#1501). */
export type PersistedDotRequirement = Readonly<{
  readonly writer: string;
  readonly required: number;
  readonly clockKind: DotRequirementClockKind;
  readonly patchSha: string;
  readonly patchWriter: string;
}>;

/** Unsatisfied Lamport requirement retained in persisted basis witness metadata (#1501). */
export type PersistedLamportRequirement = Readonly<{
  readonly writer: string;
  readonly required: number;
  readonly patchSha: string;
  readonly patchWriter: string;
}>;

/** Persisted whole-basis causal-closure summary used to reconstruct a witness in O(1) (#1501). */
export type PersistedCausalClosureSummary = Readonly<{
  readonly witnessedClockCounters: ReadonlyMap<string, number>;
  readonly mintedMaxDots: ReadonlyMap<string, number>;
  readonly unsatisfiedDotRequirements: readonly PersistedDotRequirement[];
  readonly unsatisfiedLamportRequirements: readonly PersistedLamportRequirement[];
}>;

type DotRequirement = CausalRequirement & Readonly<{ readonly clockKind: DotRequirementClockKind }>;

type DotRequirementBuckets = Map<string, Map<number, DotRequirement>>;
type ReadonlyDotRequirementBuckets = ReadonlyMap<string, ReadonlyMap<number, DotRequirement>>;

type EnvelopeAccumulator = {
  readonly witnessedClockCounters: Map<string, number>;
  readonly witnessedLamports: Map<string, Set<number>>;
  readonly mintedMaxDots: Map<string, number>;
  readonly dotRequirements: DotRequirementBuckets;
  readonly lamportRequirements: Map<string, CausalRequirement>;
};

type WitnessFields = Readonly<{
  readonly status: CausalClosureStatus;
  readonly witnessedClockCounters: ReadonlyMap<string, number>;
  readonly witnessedLamports: ReadonlyMap<string, ReadonlySet<number>>;
  readonly hasCompleteLamports: boolean;
  readonly mintedMaxDots: ReadonlyMap<string, number>;
  readonly dotRequirements: ReadonlyDotRequirementBuckets;
  readonly lamportRequirements: ReadonlyMap<string, CausalRequirement>;
  readonly gaps: readonly CausalGap[];
}>;

const EMPTY_CLOCKS: ReadonlyMap<string, number> = new Map();

const OBSTRUCTION_CODES: Readonly<Record<CausalClosureStatus, string | null>> = Object.freeze({
  closed: null,
  'torn-causal-gap': E_DERIVATION_CAUSAL_GAP,
  unwitnessed: E_DERIVATION_CAUSAL_UNWITNESSED,
});

/**
 * Immutable genesis-to-frontier vector-clock and Lamport causal closure witness (#1481).
 * Tracks self-allocated writer counter progression (`witnessedClockCounters`)
 * separately from minted add/reassertion dots (`mintedMaxDots`) and Lamport
 * clocks so legitimate non-add counter gaps and property-only patches are
 * preserved, while exact per-OR-Set dot membership lives in
 * `ExactDotMembershipWitness`.
 */
export default class CausalClosureWitness {
  readonly status: CausalClosureStatus;
  readonly witnessedClockCounters: ReadonlyMap<string, number>;
  readonly witnessedLamports: ReadonlyMap<string, ReadonlySet<number>>;
  readonly hasCompleteLamports: boolean;
  readonly mintedMaxDots: ReadonlyMap<string, number>;
  readonly requiredMaxDots: ReadonlyMap<string, number>;
  readonly requiredLamports: ReadonlyMap<string, number>;
  readonly gaps: readonly CausalGap[];
  readonly #dotRequirements: ReadonlyDotRequirementBuckets;
  readonly #lamportRequirements: ReadonlyMap<string, CausalRequirement>;

  private constructor(fields: WitnessFields) {
    this.status = fields.status;
    this.witnessedClockCounters = fields.witnessedClockCounters;
    this.witnessedLamports = fields.witnessedLamports;
    this.hasCompleteLamports = fields.hasCompleteLamports;
    this.mintedMaxDots = fields.mintedMaxDots;
    this.#dotRequirements = fields.dotRequirements;
    this.#lamportRequirements = fields.lamportRequirements;
    this.requiredMaxDots = projectDotRequirements(fields.dotRequirements);
    this.requiredLamports = projectRequirements(fields.lamportRequirements);
    this.gaps = fields.gaps;
    Object.freeze(this);
  }

  /** True when the witnessed envelope has zero unsatisfied causal dependencies. */
  get isClosed(): boolean {
    return this.status === 'closed';
  }

  /** Obstruction code for non-closed witnesses, or null when closed. */
  get obstructionCode(): string | null {
    return OBSTRUCTION_CODES[this.status];
  }

  /** Fail-closed witness used when a derivation is constructed without chain auditing. */
  static unwitnessed(): CausalClosureWitness {
    return new CausalClosureWitness({
      status: 'unwitnessed',
      witnessedClockCounters: new Map(),
      witnessedLamports: new Map(),
      hasCompleteLamports: false,
      mintedMaxDots: new Map(),
      dotRequirements: new Map(),
      lamportRequirements: new Map(),
      gaps: Object.freeze([]),
    });
  }

  /** Computes a genesis-to-frontier causal closure witness over all `entries`. */
  static fromGenesis(entries: readonly PatchEntry[], frontier: ConeFrontier): CausalClosureWitness {
    requireFrontier(frontier);
    const envelope = emptyEnvelope();
    ingestEntries(envelope, entries);
    return CausalClosureWitness.#evaluate(envelope, frontier, true);
  }

  /** Computes a causal closure witness over delta `entries` seeded with O(1)-inspected base writer clocks (#1484). */
  static fromBaseAndDelta(args: Readonly<{
    readonly baseClockCounters: ReadonlyMap<string, number>;
    readonly baseWitnessedLamports?: ReadonlyMap<string, Iterable<number>>;
    readonly entries: readonly PatchEntry[];
    readonly frontier: ConeFrontier;
  }>): CausalClosureWitness {
    requireFrontier(args.frontier);
    const envelope = emptyEnvelope();
    mergeBaseClocks(envelope.witnessedClockCounters, args.baseClockCounters);
    mergeBaseLamports(envelope.witnessedLamports, args.baseWitnessedLamports);
    ingestEntries(envelope, args.entries);
    return CausalClosureWitness.#evaluate(envelope, args.frontier, false);
  }

  /** Reconstructs a causal closure witness from a persisted whole-basis summary (#1501). */
  static fromPersistedSummary(summary: PersistedCausalClosureSummary, frontier: ConeFrontier): CausalClosureWitness {
    requireFrontier(frontier);
    const envelope = emptyEnvelope();
    mergeBaseClocks(envelope.witnessedClockCounters, summary.witnessedClockCounters);
    mergeBaseClocks(envelope.mintedMaxDots, summary.mintedMaxDots);
    for (const req of summary.unsatisfiedDotRequirements) {
      recordDotRequirement(envelope.dotRequirements, req.writer, {
        patchSha: req.patchSha, patchWriter: req.patchWriter, required: req.required, clockKind: req.clockKind,
      });
    }
    for (const req of summary.unsatisfiedLamportRequirements) {
      recordRequirement(envelope.lamportRequirements, req.writer, {
        patchSha: req.patchSha, patchWriter: req.patchWriter, required: req.required,
      });
    }
    return CausalClosureWitness.#evaluate(envelope, frontier, false);
  }

  /** Canonically sorted dot-clock requirements that remain unsatisfied in this witness (#1501). */
  unsatisfiedDotRequirements(): readonly PersistedDotRequirement[] {
    const unsatisfied: PersistedDotRequirement[] = [];
    for (const [writer, bucket] of this.#dotRequirements) {
      const covered = this.witnessedClockCounters.get(writer) ?? 0;
      const lamports = this.witnessedLamports.get(writer);
      for (const req of bucket.values()) {
        if (!isDotRequirementSatisfied(req, covered, lamports)) {
          unsatisfied.push(Object.freeze({
            writer, required: req.required, clockKind: req.clockKind, patchSha: req.patchSha, patchWriter: req.patchWriter,
          }));
        }
      }
    }
    return Object.freeze(unsatisfied.sort(comparePersistedDotRequirements));
  }

  /** Canonically sorted Lamport requirements unsatisfied against `frontier` (#1501). */
  unsatisfiedLamportRequirements(frontier: ConeFrontier): readonly PersistedLamportRequirement[] {
    requireFrontier(frontier);
    const unsatisfied: PersistedLamportRequirement[] = [];
    for (const [writer, req] of this.#lamportRequirements) {
      if ((frontier.position(writer)?.lamport ?? 0) < req.required) {
        unsatisfied.push(Object.freeze({
          writer, required: req.required, patchSha: req.patchSha, patchWriter: req.patchWriter,
        }));
      }
    }
    return Object.freeze(unsatisfied.sort(comparePersistedLamportRequirements));
  }

  /** Extends a witnessed envelope with incremental delta `entries` and re-evaluates against `frontier`. */
  extended(entries: readonly PatchEntry[], frontier: ConeFrontier): CausalClosureWitness {
    return this.extendedWithBaseClocks({ baseClockCounters: EMPTY_CLOCKS, entries, frontier });
  }

  /** Extends a witnessed envelope with additional O(1)-inspected base clocks and delta `entries` (#1484). */
  extendedWithBaseClocks(args: Readonly<{
    readonly baseClockCounters: ReadonlyMap<string, number>;
    readonly baseWitnessedLamports?: ReadonlyMap<string, Iterable<number>>;
    readonly entries: readonly PatchEntry[];
    readonly frontier: ConeFrontier;
  }>): CausalClosureWitness {
    if (this.status === 'unwitnessed') {
      throw new ConeRecordError('Cannot extend an unwitnessed causal closure without verifying from genesis', {
        code: E_DERIVATION_CAUSAL_UNWITNESSED,
      });
    }
    requireFrontier(args.frontier);
    const envelope: EnvelopeAccumulator = {
      witnessedClockCounters: new Map(this.witnessedClockCounters),
      witnessedLamports: cloneLamports(this.witnessedLamports),
      mintedMaxDots: new Map(this.mintedMaxDots),
      dotRequirements: cloneDotRequirements(this.#dotRequirements),
      lamportRequirements: new Map(this.#lamportRequirements),
    };
    mergeBaseClocks(envelope.witnessedClockCounters, args.baseClockCounters);
    mergeBaseLamports(envelope.witnessedLamports, args.baseWitnessedLamports);
    ingestEntries(envelope, args.entries);
    return CausalClosureWitness.#evaluate(envelope, args.frontier, this.hasCompleteLamports);
  }

  static #evaluate(envelope: EnvelopeAccumulator, frontier: ConeFrontier, hasCompleteLamports: boolean): CausalClosureWitness {
    const gaps: CausalGap[] = [];
    collectDotGaps(envelope, gaps);
    collectLamportGaps(envelope.lamportRequirements, frontier, gaps);
    gaps.sort(compareGaps);
    return new CausalClosureWitness({
      status: gaps.length === 0 ? 'closed' : 'torn-causal-gap',
      witnessedClockCounters: sortedMap(envelope.witnessedClockCounters),
      witnessedLamports: sortedLamports(envelope.witnessedLamports),
      hasCompleteLamports,
      mintedMaxDots: sortedMap(envelope.mintedMaxDots),
      dotRequirements: sortedMap(envelope.dotRequirements),
      lamportRequirements: sortedMap(envelope.lamportRequirements),
      gaps: Object.freeze(gaps),
    });
  }
}

function requireFrontier(frontier: ConeFrontier): void {
  if (!(frontier instanceof ConeFrontier)) {
    throw new ConeRecordError('CausalClosureWitness requires a ConeFrontier', { code: 'E_CONE_RECORD_CORRUPT' });
  }
}

function emptyEnvelope(): EnvelopeAccumulator {
  return {
    witnessedClockCounters: new Map(), witnessedLamports: new Map(), mintedMaxDots: new Map(),
    dotRequirements: new Map(), lamportRequirements: new Map(),
  };
}

function mergeBaseClocks(target: Map<string, number>, source: ReadonlyMap<string, number>): void {
  for (const [writer, counter] of source) { recordMax(target, writer, counter); }
}

function mergeBaseLamports(target: Map<string, Set<number>>, source: ReadonlyMap<string, Iterable<number>> | undefined): void {
  if (source === undefined) { return; }
  for (const [writer, lamports] of source) {
    for (const lamport of lamports) { recordLamport(target, writer, lamport); }
  }
}

function cloneLamports(source: ReadonlyMap<string, ReadonlySet<number>>): Map<string, Set<number>> {
  return new Map([...source].map(([writer, lamports]) => [writer, new Set(lamports)]));
}

function cloneDotRequirements(source: ReadonlyDotRequirementBuckets): DotRequirementBuckets {
  return new Map([...source].map(([writer, bucket]) => [writer, new Map(bucket)]));
}

function ingestEntries(envelope: EnvelopeAccumulator, entries: readonly PatchEntry[]): void {
  for (const entry of entries) {
    recordLamport(envelope.witnessedLamports, entry.patch.writer, entry.patch.lamport);
    ingestContextDots(envelope, entry);
    ingestObservedLamports(envelope.lamportRequirements, entry);
    ingestMintedOps(envelope, entry);
  }
}

function ingestContextDots(envelope: EnvelopeAccumulator, entry: PatchEntry): void {
  const clockKind: DotRequirementClockKind = entry.patch.observedFrontier === undefined ? 'legacy-watermark' : 'dot';
  for (const [writer, counter] of VersionVector.from(entry.patch.context).entries()) {
    if (writer === entry.patch.writer) { recordMax(envelope.witnessedClockCounters, writer, counter); }
    recordDotRequirement(envelope.dotRequirements, writer, {
      patchSha: entry.sha, patchWriter: entry.patch.writer, required: counter, clockKind,
    });
  }
}

function ingestObservedLamports(requirements: Map<string, CausalRequirement>, entry: PatchEntry): void {
  for (const head of entry.patch.observedFrontier?.heads ?? []) {
    recordRequirement(requirements, head.writerId, {
      patchSha: entry.sha, patchWriter: entry.patch.writer, required: head.lamport,
    });
  }
}

function ingestMintedOps(envelope: EnvelopeAccumulator, entry: PatchEntry): void {
  for (const op of entry.patch.ops) { recordOpMintedDots(envelope, op); }
}

function recordOpMintedDots(envelope: EnvelopeAccumulator, op: PatchOp): void {
  if (op instanceof NodeAdd || op instanceof EdgeAdd) {
    recordMintedDot(envelope, op.dot.writerId, op.dot.counter);
    return;
  }
  if (op instanceof ReferenceAttach) {
    for (const dot of op.dots) { recordMintedDot(envelope, dot.writerId, dot.counter); }
  }
}

function recordMintedDot(envelope: EnvelopeAccumulator, writer: string, counter: number): void {
  recordMax(envelope.mintedMaxDots, writer, counter);
  recordMax(envelope.witnessedClockCounters, writer, counter);
}

function collectDotGaps(envelope: EnvelopeAccumulator, gaps: CausalGap[]): void {
  for (const [writer, bucket] of envelope.dotRequirements) {
    const covered = envelope.witnessedClockCounters.get(writer) ?? 0;
    const req = highestUnsatisfiedDotRequirement(bucket, covered, envelope.witnessedLamports.get(writer));
    if (req !== null) {
      gaps.push(Object.freeze({
        patchSha: req.patchSha, patchWriter: req.patchWriter, writer, dimension: 'dot', required: req.required, covered,
      }));
    }
  }
}

function highestUnsatisfiedDotRequirement(
  bucket: ReadonlyMap<number, DotRequirement>, covered: number, lamports: ReadonlySet<number> | undefined,
): DotRequirement | null {
  let highest: DotRequirement | null = null;
  for (const req of bucket.values()) {
    if (!isDotRequirementSatisfied(req, covered, lamports) && isHigherThan(req, highest)) { highest = req; }
  }
  return highest;
}

function isDotRequirementSatisfied(req: DotRequirement, covered: number, lamports: ReadonlySet<number> | undefined): boolean {
  return covered >= req.required || (req.clockKind === 'legacy-watermark' && lamports?.has(req.required) === true);
}

function isHigherThan(candidate: DotRequirement, current: DotRequirement | null): boolean {
  return current === null || candidate.required > current.required;
}

function collectLamportGaps(requirements: ReadonlyMap<string, CausalRequirement>, frontier: ConeFrontier, gaps: CausalGap[]): void {
  for (const [writer, req] of requirements) {
    const covered = frontier.position(writer)?.lamport ?? 0;
    if (covered < req.required) {
      gaps.push(Object.freeze({
        patchSha: req.patchSha, patchWriter: req.patchWriter, writer, dimension: 'lamport', required: req.required, covered,
      }));
    }
  }
}

function recordMax(target: Map<string, number>, writer: string, value: number): void {
  if (value > (target.get(writer) ?? 0)) { target.set(writer, value); }
}

function recordLamport(target: Map<string, Set<number>>, writer: string, lamport: number): void {
  const existing = target.get(writer);
  if (existing !== undefined) { existing.add(lamport); } else { target.set(writer, new Set([lamport])); }
}

function recordDotRequirement(target: DotRequirementBuckets, writer: string, candidate: DotRequirement): void {
  const bucket = target.get(writer) ?? new Map<number, DotRequirement>();
  const existing = bucket.get(candidate.required);
  if (existing === undefined || isPreferredDotRequirement(candidate, existing)) {
    bucket.set(candidate.required, Object.freeze(candidate));
  }
  target.set(writer, bucket);
}

function isPreferredDotRequirement(candidate: DotRequirement, existing: DotRequirement): boolean {
  return candidate.clockKind !== existing.clockKind ? candidate.clockKind === 'dot' : isPreferredRequirement(candidate, existing);
}

function recordRequirement(target: Map<string, CausalRequirement>, writer: string, candidate: CausalRequirement): void {
  const existing = target.get(writer);
  if (existing === undefined || isPreferredRequirement(candidate, existing)) { target.set(writer, Object.freeze(candidate)); }
}

function isPreferredRequirement(candidate: CausalRequirement, existing: CausalRequirement): boolean {
  if (candidate.required !== existing.required) { return candidate.required > existing.required; }
  return (compareStrings(candidate.patchWriter, existing.patchWriter) || compareStrings(candidate.patchSha, existing.patchSha)) < 0;
}

function projectDotRequirements(buckets: ReadonlyDotRequirementBuckets): ReadonlyMap<string, number> {
  return new Map([...buckets].map(([writer, bucket]) => [writer, maxRequiredInBucket(bucket)]));
}

function maxRequiredInBucket(bucket: ReadonlyMap<number, CausalRequirement>): number {
  let max = 0;
  for (const required of bucket.keys()) { if (required > max) { max = required; } }
  return max;
}

function projectRequirements(requirements: ReadonlyMap<string, CausalRequirement>): ReadonlyMap<string, number> {
  return new Map([...requirements].map(([writer, req]) => [writer, req.required]));
}

function sortedLamports(source: ReadonlyMap<string, ReadonlySet<number>>): ReadonlyMap<string, ReadonlySet<number>> {
  return new Map([...source].sort(([l], [r]) => compareStrings(l, r)).map(([w, s]) => [w, new Set([...s].sort((a, b) => a - b))]));
}

function sortedMap<V>(source: ReadonlyMap<string, V>): ReadonlyMap<string, V> {
  return new Map([...source].sort(([left], [right]) => compareStrings(left, right)));
}

function compareGaps(left: CausalGap, right: CausalGap): number {
  return compareStrings(left.patchWriter, right.patchWriter) || compareStrings(left.writer, right.writer) || compareStrings(left.dimension, right.dimension);
}
