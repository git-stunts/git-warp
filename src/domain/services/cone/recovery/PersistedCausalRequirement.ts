import ConeRecordError from '../../../errors/ConeRecordError.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';

/** Construction fields that every persisted causal requirement has (#1501). */
export type PersistedCausalRequirementFields = Readonly<{
  readonly writer: string;
  readonly required: number;
  readonly patchSha: string;
  readonly patchWriter: string;
}>;

/**
 * One unsatisfied causal requirement that a whole-basis witness retains
 * (#1501): patch `patchSha` of `patchWriter` requires `required` of `writer`.
 * The kind is the subclass: `PersistedDotRequirement` or
 * `PersistedLamportRequirement`. Each subclass freezes its rows.
 */
export default abstract class PersistedCausalRequirement {
  readonly writer: string;
  readonly required: number;
  readonly patchSha: string;
  readonly patchWriter: string;

  constructor(fields: PersistedCausalRequirementFields) {
    this.writer = requireNonEmptyString(fields.writer, 'writer');
    this.required = requirePositiveInt(fields.required);
    this.patchSha = requireNonEmptyString(fields.patchSha, 'patchSha');
    this.patchWriter = requireNonEmptyString(fields.patchWriter, 'patchWriter');
  }

  /** The identity of the row: two rows of one kind with the same key are duplicates. */
  abstract identityKey(): string;

  /** Orders by the required writer, then by the required value. */
  protected compareDemand(other: PersistedCausalRequirement): number {
    return compareStrings(this.writer, other.writer) || (this.required - other.required);
  }

  /** Orders by the writer of the requiring patch, then by its SHA. */
  protected compareSource(other: PersistedCausalRequirement): number {
    return compareStrings(this.patchWriter, other.patchWriter) || compareStrings(this.patchSha, other.patchSha);
  }

  /** Joins `parts` with length prefixes, so that no two part lists share a key. */
  protected static keyOf(parts: readonly string[]): string {
    return parts.map((part) => `${String(part.length)}:${part}`).join('');
  }
}

function requireNonEmptyString(value: string, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ConeRecordError(`A persisted causal requirement needs a non-empty string ${field}`, { code: 'E_CONE_RECORD_CORRUPT' });
  }
  return value;
}

function requirePositiveInt(value: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new ConeRecordError('A persisted causal requirement needs a positive safe integer requirement', { code: 'E_CONE_RECORD_CORRUPT' });
  }
  return value;
}
