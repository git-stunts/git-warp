import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import type ConeFrontier from '../ConeFrontier.ts';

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

/**
 * Immutable genesis-to-frontier vector-clock and Lamport causal closure witness (#1481).
 */
export default class CausalClosureWitness {
  readonly status: CausalClosureStatus;
  readonly witnessedClockCounters: ReadonlyMap<string, number>;
  readonly mintedMaxDots: ReadonlyMap<string, number>;
  readonly requiredMaxDots: ReadonlyMap<string, number>;
  readonly requiredLamports: ReadonlyMap<string, number>;
  readonly gaps: readonly CausalGap[];

  private constructor(status: CausalClosureStatus) {
    this.status = status;
    this.witnessedClockCounters = new Map();
    this.mintedMaxDots = new Map();
    this.requiredMaxDots = new Map();
    this.requiredLamports = new Map();
    this.gaps = Object.freeze([]);
    Object.freeze(this);
  }

  /** True when the witnessed envelope has zero unsatisfied causal dependencies. */
  get isClosed(): boolean {
    return this.status === 'closed';
  }

  /** Obstruction code for non-closed witnesses, or null when closed. */
  get obstructionCode(): string | null {
    return this.status === 'closed' ? null : E_DERIVATION_CAUSAL_UNWITNESSED;
  }

  /** Fail-closed witness used when a derivation is constructed without chain auditing. */
  static unwitnessed(): CausalClosureWitness {
    return new CausalClosureWitness('unwitnessed');
  }

  /** Computes a genesis-to-frontier causal closure witness over all `entries`. */
  static fromGenesis(_entries: readonly PatchEntry[], _frontier: ConeFrontier): CausalClosureWitness {
    return CausalClosureWitness.unwitnessed();
  }

  /** Extends a witnessed envelope with incremental delta `entries` and re-evaluates against `frontier`. */
  extended(_entries: readonly PatchEntry[], _frontier: ConeFrontier): CausalClosureWitness {
    throw new ConeRecordError('CausalClosureWitness.extended is not implemented yet', {
      code: E_DERIVATION_CAUSAL_UNWITNESSED,
    });
  }
}
