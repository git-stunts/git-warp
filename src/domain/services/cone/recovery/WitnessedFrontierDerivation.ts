import ConeRecordError from '../../../errors/ConeRecordError.ts';
import CausalClosureWitness from './CausalClosureWitness.ts';
import DerivationSupportAssessment, {
  type SupportAssessmentOptions,
} from './DerivationSupportAssessment.ts';
import DotMembershipAssessment from './DotMembershipAssessment.ts';
import ExactDotMembershipWitness from './ExactDotMembershipWitness.ts';
import VerifiedDerivationRecord from './VerifiedDerivationRecord.ts';

/** Constructor fields for a witnessed frontier derivation (#1481). */
export type WitnessedFrontierDerivationFields = Readonly<{
  readonly derivation: VerifiedDerivationRecord;
  readonly causalClosure: CausalClosureWitness;
  readonly dotMembership: ExactDotMembershipWitness;
}>;

/**
 * Immutable pairing of a `VerifiedDerivationRecord` with its independent
 * `CausalClosureWitness` and `ExactDotMembershipWitness` (#1481).
 */
export default class WitnessedFrontierDerivation {
  readonly derivation: VerifiedDerivationRecord;
  readonly causalClosure: CausalClosureWitness;
  readonly dotMembership: ExactDotMembershipWitness;

  constructor(fields: WitnessedFrontierDerivationFields) {
    requireField(fields.derivation instanceof VerifiedDerivationRecord, 'derivation', 'VerifiedDerivationRecord');
    requireField(fields.causalClosure instanceof CausalClosureWitness, 'causalClosure', 'CausalClosureWitness');
    requireField(fields.dotMembership instanceof ExactDotMembershipWitness, 'dotMembership', 'ExactDotMembershipWitness');
    this.derivation = fields.derivation;
    this.causalClosure = fields.causalClosure;
    this.dotMembership = fields.dotMembership;
    Object.freeze(this);
  }

  /** Assesses exact per-OR-Set dot membership against optional live writer tips. */
  assessDotMembership(liveTips: ReadonlyMap<string, string> | null): DotMembershipAssessment {
    return DotMembershipAssessment.evaluate({
      frontier: this.derivation.frontier,
      causalClosure: this.causalClosure,
      dotMembership: this.dotMembership,
      liveTips,
    });
  }

  /** Computes a zero-I/O multi-dimensional support assessment for this witnessed derivation (#1482). */
  assessSupport(
    liveTips: ReadonlyMap<string, string> | null,
    options?: SupportAssessmentOptions,
  ): DerivationSupportAssessment {
    return DerivationSupportAssessment.for(this, liveTips, options);
  }
}

function requireField(valid: boolean, field: string, expected: string): void {
  if (!valid) {
    throw new ConeRecordError(`WitnessedFrontierDerivation requires ${field} to be a ${expected}`, {
      code: 'E_CONE_RECORD_CORRUPT',
      context: { field, expected },
    });
  }
}
