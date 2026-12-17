import ConeRecordError from '../../../errors/ConeRecordError.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import type { DotRequirementClockKind } from './CausalClosureWitness.ts';
import PersistedCausalRequirement, { type PersistedCausalRequirementFields } from './PersistedCausalRequirement.ts';

/** Construction fields of a persisted dot-clock requirement (#1501). */
export type PersistedDotRequirementFields = PersistedCausalRequirementFields & Readonly<{
  readonly clockKind: DotRequirementClockKind;
}>;

/** Unsatisfied dot-clock requirement retained in persisted basis witness metadata (#1501). */
export default class PersistedDotRequirement extends PersistedCausalRequirement {
  readonly clockKind: DotRequirementClockKind;

  constructor(fields: PersistedDotRequirementFields) {
    super(fields);
    if (fields.clockKind !== 'dot' && fields.clockKind !== 'legacy-watermark') {
      throw new ConeRecordError('A persisted dot requirement needs the clock kind dot or legacy-watermark', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    this.clockKind = fields.clockKind;
    Object.freeze(this);
  }

  /** The canonical persisted order: writer, requirement, clock kind, patch writer, patch SHA. */
  compareTo(other: PersistedDotRequirement): number {
    return this.compareDemand(other) || compareStrings(this.clockKind, other.clockKind) || this.compareSource(other);
  }

  override identityKey(): string {
    return PersistedCausalRequirement.keyOf([this.writer, String(this.required), this.clockKind, this.patchSha, this.patchWriter]);
  }
}
