import PersistedCausalRequirement, { type PersistedCausalRequirementFields } from './PersistedCausalRequirement.ts';

/** Construction fields of a persisted Lamport requirement (#1501). */
export type PersistedLamportRequirementFields = PersistedCausalRequirementFields;

/** Unsatisfied Lamport requirement retained in persisted basis witness metadata (#1501). */
export default class PersistedLamportRequirement extends PersistedCausalRequirement {
  constructor(fields: PersistedLamportRequirementFields) {
    super(fields);
    Object.freeze(this);
  }

  /** The canonical persisted order: writer, requirement, patch writer, patch SHA. */
  compareTo(other: PersistedLamportRequirement): number {
    return this.compareDemand(other) || this.compareSource(other);
  }

  override identityKey(): string {
    return PersistedCausalRequirement.keyOf([this.writer, String(this.required), this.patchSha, this.patchWriter]);
  }
}
