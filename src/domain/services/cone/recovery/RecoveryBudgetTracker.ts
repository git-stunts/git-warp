import ConeRecordError from '../../../errors/ConeRecordError.ts';
import RecoveryBudgetError, {
  type RecoveryBudgetLimits,
  type RecoveryBudgetUsage,
} from '../../../errors/RecoveryBudgetError.ts';
import { requireCount } from '../ConeRecordValidation.ts';

/** Options configuring budget enforcement, optionally sharing a cumulative tracker across steps (#1483). */
export type RecoveryBudgetOptions = RecoveryBudgetLimits & Readonly<{
  readonly tracker?: RecoveryBudgetTracker;
}>;

/** Validates optional non-negative integer recovery budget limits and returns a frozen copy (#1483). */
export function validateRecoveryBudgetLimits(limits: RecoveryBudgetLimits): RecoveryBudgetLimits {
  requireOptionalLimit(limits.maxPatchDecodes, 'maxPatchDecodes');
  requireOptionalLimit(limits.maxResurrectionReads, 'maxResurrectionReads');
  requireOptionalLimit(limits.maxTotalPatchReads, 'maxTotalPatchReads');
  return Object.freeze({
    ...(limits.maxPatchDecodes === undefined ? {} : { maxPatchDecodes: limits.maxPatchDecodes }),
    ...(limits.maxResurrectionReads === undefined ? {} : { maxResurrectionReads: limits.maxResurrectionReads }),
    ...(limits.maxTotalPatchReads === undefined ? {} : { maxTotalPatchReads: limits.maxTotalPatchReads }),
  });
}

/** Mutable counter shared across one or more metered recovery steps to enforce cumulative bounds (#1483). */
export default class RecoveryBudgetTracker {
  #patchDecodes = 0;
  #resurrectionReads = 0;

  /** Frozen snapshot of all patch decodes and resurrection reads consumed so far. */
  snapshot(): RecoveryBudgetUsage {
    return Object.freeze({
      patchDecodes: this.#patchDecodes,
      resurrectionReads: this.#resurrectionReads,
      totalPatchReads: this.#patchDecodes + this.#resurrectionReads,
    });
  }

  /** Verifies that `count` additional patch decodes would stay within `limits` without mutating usage (#1484). */
  assertCanDecode(count: number, limits: RecoveryBudgetLimits): void {
    const validatedCount = requireCount(count, 'count');
    const validatedLimits = validateRecoveryBudgetLimits(limits);
    const prospective = Object.freeze({
      patchDecodes: this.#patchDecodes + validatedCount,
      resurrectionReads: this.#resurrectionReads,
      totalPatchReads: this.#patchDecodes + this.#resurrectionReads + validatedCount,
    });
    enforceLimits(prospective, validatedLimits);
  }

  /** Charges `count` decoded patches and throws `RecoveryBudgetError` if any limit is exceeded. */
  chargeDecodes(count: number, limits: RecoveryBudgetLimits): void {
    const validatedCount = requireCount(count, 'count');
    const validatedLimits = validateRecoveryBudgetLimits(limits);
    this.#patchDecodes += validatedCount;
    enforceLimits(this.snapshot(), validatedLimits);
  }

  /** Charges one direct `patchAt` resurrection read and throws `RecoveryBudgetError` if any limit is exceeded. */
  chargeResurrection(limits: RecoveryBudgetLimits): void {
    const validatedLimits = validateRecoveryBudgetLimits(limits);
    this.#resurrectionReads += 1;
    enforceLimits(this.snapshot(), validatedLimits);
  }
}

function requireOptionalLimit(value: number | undefined, field: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
    throw new ConeRecordError(`Recovery budget ${field} must be a non-negative integer`, {
      context: { field, value },
    });
  }
}

function enforceLimits(usage: RecoveryBudgetUsage, limits: RecoveryBudgetLimits): void {
  if (exceeded(usage.patchDecodes, limits.maxPatchDecodes)
    || exceeded(usage.resurrectionReads, limits.maxResurrectionReads)
    || exceeded(usage.totalPatchReads, limits.maxTotalPatchReads)) {
    throw new RecoveryBudgetError(usage, limits);
  }
}

function exceeded(actual: number, limit: number | undefined): boolean {
  return limit !== undefined && actual > limit;
}
