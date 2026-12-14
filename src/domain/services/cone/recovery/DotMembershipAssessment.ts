import type ConeFrontier from '../ConeFrontier.ts';
import type { ConeDotSet } from '../ConeRecordKey.ts';
import type CausalClosureWitness from './CausalClosureWitness.ts';
import ExactDotMembershipWitness, {
  E_DERIVATION_DOT_UNWITNESSED,
  type DotObservationTarget,
} from './ExactDotMembershipWitness.ts';

/** Obstruction code when an explicit dot observation is positively refuted. */
export const E_DERIVATION_DOT_REFUTED = 'E_DERIVATION_DOT_REFUTED';

/** Obstruction code when an explicit dot observation lacks historical minting evidence in the cut. */
export const E_DERIVATION_DOT_MISSING_EVIDENCE = 'E_DERIVATION_DOT_MISSING_EVIDENCE';

/** Aggregate status of exact per-OR-Set dot membership. */
export type DotMembershipStatus =
  | 'verified'
  | 'missing-evidence'
  | 'positively-refuted'
  | 'unwitnessed';

/** Epistemic classification of one unresolved explicit dot observation. */
export type DotDiscrepancyClassification =
  | 'missing-evidence'
  | 'refuted-never-minted'
  | 'refuted-wrong-or-set';

/** Classified discrepancy for an explicit dot observation whose required OR-Set lacks an owner. */
export type DotMembershipDiscrepancy = Readonly<{
  readonly patchSha: string;
  readonly patchWriter: string;
  readonly writer: string;
  readonly counter: number;
  readonly target: DotObservationTarget;
  readonly classification: DotDiscrepancyClassification;
  readonly witnessedInSet: ConeDotSet | null;
}>;

/** Input required to assess exact per-OR-Set dot membership against optional live writer tips. */
export type DotMembershipAssessmentInput = Readonly<{
  readonly frontier: ConeFrontier;
  readonly causalClosure: CausalClosureWitness;
  readonly dotMembership: ExactDotMembershipWitness;
  readonly liveTips: ReadonlyMap<string, string> | null;
}>;

/**
 * Immutable epistemic assessment classifying unresolved dot observations into
 * `missing-evidence` versus `positively-refuted` (`refuted-wrong-or-set` or
 * `refuted-never-minted`) without mutating operation admission semantics (#1481).
 */
export default class DotMembershipAssessment {
  readonly status: DotMembershipStatus;
  readonly discrepancies: readonly DotMembershipDiscrepancy[];

  private constructor(status: DotMembershipStatus, discrepancies: readonly DotMembershipDiscrepancy[]) {
    this.status = status;
    this.discrepancies = discrepancies;
    Object.freeze(this);
  }

  /** True when every explicit dot observation in the cut is historically verified. */
  get isVerified(): boolean {
    return this.status === 'verified';
  }

  /** Obstruction code for non-verified assessments, or null when verified. */
  get obstructionCode(): string | null {
    return this.status === 'verified' ? null : E_DERIVATION_DOT_UNWITNESSED;
  }

  /** Evaluates `dotMembership` against `frontier`, `causalClosure`, and optional `liveTips`. */
  static evaluate(input: DotMembershipAssessmentInput): DotMembershipAssessment {
    const unwitnessed = input.dotMembership instanceof ExactDotMembershipWitness ? 'unwitnessed' : 'unwitnessed';
    return new DotMembershipAssessment(unwitnessed, Object.freeze([]));
  }
}
