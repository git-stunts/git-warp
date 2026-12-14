import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import VersionVector from '../../../crdt/VersionVector.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import EdgeAdd from '../../../types/ops/EdgeAdd.ts';
import NodeAdd from '../../../types/ops/NodeAdd.ts';
import ReferenceAttach from '../../../types/ops/ReferenceAttach.ts';
import type { PatchOp } from '../../../types/ops/unions.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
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

type EnvelopeAccumulator = {
  readonly witnessedClockCounters: Map<string, number>;
  readonly mintedMaxDots: Map<string, number>;
  readonly dotRequirements: Map<string, CausalRequirement>;
  readonly lamportRequirements: Map<string, CausalRequirement>;
};

type WitnessFields = Readonly<{
  readonly status: CausalClosureStatus;
  readonly witnessedClockCounters: ReadonlyMap<string, number>;
  readonly mintedMaxDots: ReadonlyMap<string, number>;
  readonly dotRequirements: ReadonlyMap<string, CausalRequirement>;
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
  readonly mintedMaxDots: ReadonlyMap<string, number>;
  readonly requiredMaxDots: ReadonlyMap<string, number>;
  readonly requiredLamports: ReadonlyMap<string, number>;
  readonly gaps: readonly CausalGap[];
  readonly #dotRequirements: ReadonlyMap<string, CausalRequirement>;
  readonly #lamportRequirements: ReadonlyMap<string, CausalRequirement>;

  private constructor(fields: WitnessFields) {
    this.status = fields.status;
    this.witnessedClockCounters = fields.witnessedClockCounters;
    this.mintedMaxDots = fields.mintedMaxDots;
    this.#dotRequirements = fields.dotRequirements;
    this.#lamportRequirements = fields.lamportRequirements;
    this.requiredMaxDots = projectRequirements(fields.dotRequirements);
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
    return CausalClosureWitness.#evaluate(envelope, frontier);
  }

  /** Computes a causal closure witness over delta `entries` seeded with O(1)-inspected base writer clocks (#1484). */
  static fromBaseAndDelta(args: Readonly<{
    readonly baseClockCounters: ReadonlyMap<string, number>;
    readonly entries: readonly PatchEntry[];
    readonly frontier: ConeFrontier;
  }>): CausalClosureWitness {
    requireFrontier(args.frontier);
    const envelope = emptyEnvelope();
    for (const [writer, counter] of args.baseClockCounters) {
      recordMax(envelope.witnessedClockCounters, writer, counter);
    }
    ingestEntries(envelope, args.entries);
    return CausalClosureWitness.#evaluate(envelope, args.frontier);
  }

  /** Extends a witnessed envelope with incremental delta `entries` and re-evaluates against `frontier`. */
  extended(entries: readonly PatchEntry[], frontier: ConeFrontier): CausalClosureWitness {
    return this.extendedWithBaseClocks({ baseClockCounters: EMPTY_CLOCKS, entries, frontier });
  }

  /** Extends a witnessed envelope with additional O(1)-inspected base clocks and delta `entries` (#1484). */
  extendedWithBaseClocks(args: Readonly<{
    readonly baseClockCounters: ReadonlyMap<string, number>;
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
      mintedMaxDots: new Map(this.mintedMaxDots),
      dotRequirements: new Map(this.#dotRequirements),
      lamportRequirements: new Map(this.#lamportRequirements),
    };
    for (const [writer, counter] of args.baseClockCounters) {
      recordMax(envelope.witnessedClockCounters, writer, counter);
    }
    ingestEntries(envelope, args.entries);
    return CausalClosureWitness.#evaluate(envelope, args.frontier);
  }

  static #evaluate(envelope: EnvelopeAccumulator, frontier: ConeFrontier): CausalClosureWitness {
    const gaps: CausalGap[] = [];
    collectDotGaps(envelope, gaps);
    collectLamportGaps(envelope.lamportRequirements, frontier, gaps);
    gaps.sort(compareGaps);
    return new CausalClosureWitness({
      status: gaps.length === 0 ? 'closed' : 'torn-causal-gap',
      witnessedClockCounters: sortedMap(envelope.witnessedClockCounters),
      mintedMaxDots: sortedMap(envelope.mintedMaxDots),
      dotRequirements: sortedMap(envelope.dotRequirements),
      lamportRequirements: sortedMap(envelope.lamportRequirements),
      gaps: Object.freeze(gaps),
    });
  }
}

function requireFrontier(frontier: ConeFrontier): void {
  if (!(frontier instanceof ConeFrontier)) {
    throw new ConeRecordError('CausalClosureWitness requires a ConeFrontier', {
      code: 'E_CONE_RECORD_CORRUPT',
    });
  }
}

function emptyEnvelope(): EnvelopeAccumulator {
  return {
    witnessedClockCounters: new Map(),
    mintedMaxDots: new Map(),
    dotRequirements: new Map(),
    lamportRequirements: new Map(),
  };
}

function ingestEntries(envelope: EnvelopeAccumulator, entries: readonly PatchEntry[]): void {
  for (const entry of entries) {
    ingestContextDots(envelope, entry);
    ingestObservedLamports(envelope.lamportRequirements, entry);
    ingestMintedOps(envelope, entry);
  }
}

function ingestContextDots(envelope: EnvelopeAccumulator, entry: PatchEntry): void {
  for (const [writer, counter] of VersionVector.from(entry.patch.context).entries()) {
    if (writer === entry.patch.writer) {
      recordMax(envelope.witnessedClockCounters, writer, counter);
    }
    recordRequirement(envelope.dotRequirements, writer, {
      patchSha: entry.sha,
      patchWriter: entry.patch.writer,
      required: counter,
    });
  }
}

function ingestObservedLamports(requirements: Map<string, CausalRequirement>, entry: PatchEntry): void {
  for (const head of entry.patch.observedFrontier?.heads ?? []) {
    recordRequirement(requirements, head.writerId, {
      patchSha: entry.sha,
      patchWriter: entry.patch.writer,
      required: head.lamport,
    });
  }
}

function ingestMintedOps(envelope: EnvelopeAccumulator, entry: PatchEntry): void {
  for (const op of entry.patch.ops) {
    recordOpMintedDots(envelope, op);
  }
}

function recordOpMintedDots(envelope: EnvelopeAccumulator, op: PatchOp): void {
  if (op instanceof NodeAdd || op instanceof EdgeAdd) {
    recordMintedDot(envelope, op.dot.writerId, op.dot.counter);
    return;
  }
  if (op instanceof ReferenceAttach) {
    for (const dot of op.dots) {
      recordMintedDot(envelope, dot.writerId, dot.counter);
    }
  }
}

function recordMintedDot(envelope: EnvelopeAccumulator, writer: string, counter: number): void {
  recordMax(envelope.mintedMaxDots, writer, counter);
  recordMax(envelope.witnessedClockCounters, writer, counter);
}

function collectDotGaps(envelope: EnvelopeAccumulator, gaps: CausalGap[]): void {
  for (const [writer, req] of envelope.dotRequirements) {
    const covered = envelope.witnessedClockCounters.get(writer) ?? 0;
    if (covered < req.required) {
      gaps.push(Object.freeze({
        patchSha: req.patchSha,
        patchWriter: req.patchWriter,
        writer,
        dimension: 'dot',
        required: req.required,
        covered,
      }));
    }
  }
}

function collectLamportGaps(
  requirements: ReadonlyMap<string, CausalRequirement>,
  frontier: ConeFrontier,
  gaps: CausalGap[],
): void {
  for (const [writer, req] of requirements) {
    const covered = frontier.position(writer)?.lamport ?? 0;
    if (covered < req.required) {
      gaps.push(Object.freeze({
        patchSha: req.patchSha,
        patchWriter: req.patchWriter,
        writer,
        dimension: 'lamport',
        required: req.required,
        covered,
      }));
    }
  }
}

function recordMax(target: Map<string, number>, writer: string, value: number): void {
  if (value > (target.get(writer) ?? 0)) {
    target.set(writer, value);
  }
}

function recordRequirement(
  target: Map<string, CausalRequirement>,
  writer: string,
  candidate: CausalRequirement,
): void {
  const existing = target.get(writer);
  if (existing === undefined || isPreferredRequirement(candidate, existing)) {
    target.set(writer, Object.freeze(candidate));
  }
}

function isPreferredRequirement(candidate: CausalRequirement, existing: CausalRequirement): boolean {
  if (candidate.required !== existing.required) {
    return candidate.required > existing.required;
  }
  return (compareStrings(candidate.patchWriter, existing.patchWriter)
    || compareStrings(candidate.patchSha, existing.patchSha)) < 0;
}

function projectRequirements(requirements: ReadonlyMap<string, CausalRequirement>): ReadonlyMap<string, number> {
  return new Map([...requirements].map(([writer, req]) => [writer, req.required]));
}

function sortedMap<V>(source: ReadonlyMap<string, V>): ReadonlyMap<string, V> {
  return new Map([...source].sort(([left], [right]) => compareStrings(left, right)));
}

function compareGaps(left: CausalGap, right: CausalGap): number {
  return compareStrings(left.patchWriter, right.patchWriter)
    || compareStrings(left.writer, right.writer)
    || compareStrings(left.dimension, right.dimension);
}
