import ConeRecordError from '../../../errors/ConeRecordError.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import type { ConeDotSet } from '../ConeRecordKey.ts';
import type { DotObservationTargetFields } from './DotObservationTarget.ts';
import OwnerClosureDotObservationTarget from './OwnerClosureDotObservationTarget.ts';
import SetDotObservationTarget from './SetDotObservationTarget.ts';

/** Intrinsic classification of an unresolved dot observation inside the folded trie. */
export type UnresolvedDotIntrinsicFinding = 'absent-in-cut' | 'wrong-or-set';

/** The closed set of targets that a claim can hold. */
export type UnresolvedDotClaimTarget = SetDotObservationTarget | OwnerClosureDotObservationTarget;

/** Construction fields of an unresolved dot claim. A held target is valid as target fields. */
export type UnresolvedDotClaimFields = Readonly<{
  readonly patchSha: string;
  readonly patchWriter: string;
  readonly writer: string;
  readonly counter: number;
  readonly target: DotObservationTargetFields;
  readonly intrinsicFinding: UnresolvedDotIntrinsicFinding;
  readonly witnessedInSet: ConeDotSet | null;
}>;

/**
 * One explicit dot observation whose target has no historical owner in the cut
 * (#1481): patch `patchSha` of `patchWriter` observed dot `counter` of `writer`.
 * `witnessedInSet` is the other OR-Set for a wrong-or-set finding, and null for
 * an absent-in-cut finding.
 */
export default class UnresolvedDotClaim {
  readonly patchSha: string;
  readonly patchWriter: string;
  readonly writer: string;
  readonly counter: number;
  readonly target: UnresolvedDotClaimTarget;
  readonly intrinsicFinding: UnresolvedDotIntrinsicFinding;
  readonly witnessedInSet: ConeDotSet | null;

  constructor(fields: UnresolvedDotClaimFields) {
    this.patchSha = requireNonEmptyString(fields.patchSha, 'patchSha');
    this.patchWriter = requireNonEmptyString(fields.patchWriter, 'patchWriter');
    this.writer = requireNonEmptyString(fields.writer, 'writer');
    this.counter = requirePositiveInt(fields.counter);
    this.target = targetOf(fields.target);
    this.intrinsicFinding = fields.intrinsicFinding;
    this.witnessedInSet = fields.witnessedInSet;
    if (fields.witnessedInSet !== expectedWitnessedInSet(fields.intrinsicFinding, this.target)) {
      throw corrupt('An unresolved dot claim needs the other OR-Set as witnessedInSet for wrong-or-set, and null for absent-in-cut');
    }
    Object.freeze(this);
  }

  /**
   * The canonical persisted order: patch writer, writer, counter, target key,
   * patch SHA, then intrinsic finding. Two claims that compare as 0 are equal
   * in every field, because the target and the finding fix `witnessedInSet`.
   */
  compareTo(other: UnresolvedDotClaim): number {
    return this.#compareObservation(other)
      || compareStrings(this.target.key(), other.target.key())
      || compareStrings(this.patchSha, other.patchSha)
      || compareStrings(this.intrinsicFinding, other.intrinsicFinding);
  }

  /** The identity of the claim: two claims of one witness with the same key are duplicates. */
  identityKey(): string {
    return [this.patchSha, this.patchWriter, this.writer, String(this.counter), this.target.key()]
      .map((part) => `${String(part.length)}:${part}`)
      .join('');
  }

  #compareObservation(other: UnresolvedDotClaim): number {
    return compareStrings(this.patchWriter, other.patchWriter)
      || compareStrings(this.writer, other.writer)
      || (this.counter - other.counter);
  }
}

function targetOf(fields: DotObservationTargetFields): UnresolvedDotClaimTarget {
  if (fields.kind === 'set') {
    return new SetDotObservationTarget(fields.set);
  }
  if (fields.kind === 'owner-closure') {
    return new OwnerClosureDotObservationTarget(fields.sets);
  }
  throw corrupt('An unresolved dot claim needs a set target or an owner-closure target');
}

/** The one `witnessedInSet` that `finding` permits on `target`; a finding that `target` cannot have is refused. */
function expectedWitnessedInSet(finding: UnresolvedDotIntrinsicFinding, target: UnresolvedDotClaimTarget): ConeDotSet | null {
  if (finding === 'absent-in-cut') {
    return null;
  }
  if (finding === 'wrong-or-set' && target instanceof SetDotObservationTarget) {
    return target.otherSet();
  }
  throw corrupt('An unresolved dot claim needs the finding absent-in-cut, or wrong-or-set on a set target');
}

function requireNonEmptyString(value: string, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw corrupt(`An unresolved dot claim needs a non-empty string ${field}`);
  }
  return value;
}

function requirePositiveInt(value: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw corrupt('An unresolved dot claim needs a positive safe integer counter');
  }
  return value;
}

function corrupt(message: string): ConeRecordError {
  return new ConeRecordError(message, { code: 'E_CONE_RECORD_CORRUPT' });
}
