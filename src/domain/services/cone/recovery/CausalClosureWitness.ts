import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import { Dot } from '../../../crdt/Dot.ts';
import VersionVector from '../../../crdt/VersionVector.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import EdgeAdd from '../../../types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../types/ops/EdgeRemove.ts';
import NodeAdd from '../../../types/ops/NodeAdd.ts';
import NodeRemove from '../../../types/ops/NodeRemove.ts';
import ReferenceAttach from '../../../types/ops/ReferenceAttach.ts';
import type { PatchOp } from '../../../types/ops/unions.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import type ConeFrontier from '../ConeFrontier.ts';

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
  readonly mintedMaxDots: Map<string, number>;
  readonly dotRequirements: Map<string, CausalRequirement>;
  readonly lamportRequirements: Map<string, CausalRequirement>;
};

type WitnessFields = Readonly<{
  readonly status: CausalClosureStatus;
  readonly mintedMaxDots: ReadonlyMap<string, number>;
  readonly dotRequirements: ReadonlyMap<string, CausalRequirement>;
  readonly lamportRequirements: ReadonlyMap<string, CausalRequirement>;
  readonly gaps: readonly CausalGap[];
}>;

/**
 * Immutable genesis-to-frontier causal closure witness. Tracks minted dot
 * counters independently from Lamport clocks so dot requirements in
 * `patch.context` and remove/attach `observedDots` are never compared against
 * Lamport timestamps, and preserves prior requirements across incremental
 * extensions so clean deltas cannot launder an earlier torn cut.
 */
export default class CausalClosureWitness {
  readonly status: CausalClosureStatus;
  readonly mintedMaxDots: ReadonlyMap<string, number>;
  readonly requiredMaxDots: ReadonlyMap<string, number>;
  readonly requiredLamports: ReadonlyMap<string, number>;
  readonly gaps: readonly CausalGap[];
  readonly #dotRequirements: ReadonlyMap<string, CausalRequirement>;
  readonly #lamportRequirements: ReadonlyMap<string, CausalRequirement>;

  private constructor(fields: WitnessFields) {
    this.status = fields.status;
    this.mintedMaxDots = fields.mintedMaxDots;
    this.#dotRequirements = fields.dotRequirements;
    this.#lamportRequirements = fields.lamportRequirements;
    this.requiredMaxDots = projectRequirements(fields.dotRequirements);
    this.requiredLamports = projectRequirements(fields.lamportRequirements);
    this.gaps = fields.gaps;
    Object.freeze(this);
  }

  /** Fail-closed witness used when a hologram is constructed without chain auditing. */
  static unwitnessed(): CausalClosureWitness {
    return new CausalClosureWitness({
      status: 'unwitnessed',
      mintedMaxDots: new Map(),
      dotRequirements: new Map(),
      lamportRequirements: new Map(),
      gaps: Object.freeze([]),
    });
  }

  /** Computes a genesis-to-frontier causal closure witness over all `entries`. */
  static fromGenesis(entries: readonly PatchEntry[], frontier: ConeFrontier): CausalClosureWitness {
    const envelope = emptyEnvelope();
    ingestEntries(envelope, entries);
    return CausalClosureWitness.#evaluate(envelope, frontier);
  }

  /** Extends a witnessed envelope with incremental delta `entries` and re-evaluates against `frontier`. */
  extended(entries: readonly PatchEntry[], frontier: ConeFrontier): CausalClosureWitness {
    if (this.status === 'unwitnessed') {
      throw new ConeRecordError('Cannot extend an unwitnessed hologram without verifying from genesis', {
        code: 'E_DERIVATION_CAUSAL_UNWITNESSED',
      });
    }
    const envelope: EnvelopeAccumulator = {
      mintedMaxDots: new Map(this.mintedMaxDots),
      dotRequirements: new Map(this.#dotRequirements),
      lamportRequirements: new Map(this.#lamportRequirements),
    };
    ingestEntries(envelope, entries);
    return CausalClosureWitness.#evaluate(envelope, frontier);
  }

  static #evaluate(envelope: EnvelopeAccumulator, frontier: ConeFrontier): CausalClosureWitness {
    const gaps: CausalGap[] = [];
    collectDotGaps(envelope, gaps);
    collectLamportGaps(envelope.lamportRequirements, frontier, gaps);
    gaps.sort(compareGaps);
    return new CausalClosureWitness({
      status: gaps.length === 0 ? 'closed' : 'torn-causal-gap',
      mintedMaxDots: sortedMap(envelope.mintedMaxDots),
      dotRequirements: sortedMap(envelope.dotRequirements),
      lamportRequirements: sortedMap(envelope.lamportRequirements),
      gaps: Object.freeze(gaps),
    });
  }
}

function emptyEnvelope(): EnvelopeAccumulator {
  return {
    mintedMaxDots: new Map(),
    dotRequirements: new Map(),
    lamportRequirements: new Map(),
  };
}

function ingestEntries(envelope: EnvelopeAccumulator, entries: readonly PatchEntry[]): void {
  for (const entry of entries) {
    ingestContextDots(envelope.dotRequirements, entry);
    ingestObservedLamports(envelope.lamportRequirements, entry);
    ingestOps(envelope, entry);
  }
}

function ingestContextDots(requirements: Map<string, CausalRequirement>, entry: PatchEntry): void {
  for (const [writer, counter] of VersionVector.from(entry.patch.context).entries()) {
    recordRequirement(requirements, writer, { patchSha: entry.sha, patchWriter: entry.patch.writer, required: counter });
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

function ingestOps(envelope: EnvelopeAccumulator, entry: PatchEntry): void {
  for (const op of entry.patch.ops) {
    recordOpMintedDots(envelope.mintedMaxDots, op);
    recordOpObservedDots(envelope.dotRequirements, entry, op);
  }
}

function recordOpMintedDots(minted: Map<string, number>, op: PatchOp): void {
  if (op instanceof NodeAdd || op instanceof EdgeAdd) {
    recordMax(minted, op.dot.writerId, op.dot.counter);
    return;
  }
  if (op instanceof ReferenceAttach) {
    for (const dot of op.dots) {
      recordMax(minted, dot.writerId, dot.counter);
    }
  }
}

function recordOpObservedDots(
  requirements: Map<string, CausalRequirement>,
  entry: PatchEntry,
  op: PatchOp,
): void {
  const encodedDots = observedDotsOf(op);
  for (const encoded of encodedDots) {
    const dot = Dot.decode(encoded);
    recordRequirement(requirements, dot.writerId, {
      patchSha: entry.sha,
      patchWriter: entry.patch.writer,
      required: dot.counter,
    });
  }
}

function observedDotsOf(op: PatchOp): readonly string[] {
  if (op instanceof NodeRemove || op instanceof EdgeRemove) {
    return op.observedDots;
  }
  if (op instanceof ReferenceAttach) {
    return op.observed;
  }
  return [];
}

function collectDotGaps(envelope: EnvelopeAccumulator, gaps: CausalGap[]): void {
  for (const [writer, req] of envelope.dotRequirements) {
    const covered = envelope.mintedMaxDots.get(writer) ?? 0;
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
  if (existing === undefined || candidate.required > existing.required) {
    target.set(writer, Object.freeze(candidate));
  }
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
    || compareStrings(left.dimension, right.dimension)
    || (left.required - right.required);
}
