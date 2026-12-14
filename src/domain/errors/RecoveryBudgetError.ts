import WarpError from './WarpError.ts';

/** Error code raised when a derivation or incremental extension exceeds its patch-read budget (#1483). */
export const E_RECOVERY_BUDGET_EXHAUSTED = 'E_RECOVERY_BUDGET_EXHAUSTED';

/** Deterministic upper bounds on patch decodes and resurrection reads for a recovery run (#1483). */
export type RecoveryBudgetLimits = Readonly<{
  readonly maxPatchDecodes?: number;
  readonly maxResurrectionReads?: number;
  readonly maxTotalPatchReads?: number;
}>;

/** Exact patch-read usage consumed during a metered recovery run (#1483). */
export type RecoveryBudgetUsage = Readonly<{
  readonly patchDecodes: number;
  readonly resurrectionReads: number;
  readonly totalPatchReads: number;
}>;

/** Typed obstruction error raised fail-closed when a derivation exceeds its configured read budget (#1483). */
export default class RecoveryBudgetError extends WarpError {
  readonly usage: RecoveryBudgetUsage;
  readonly limits: RecoveryBudgetLimits;

  /** Constructs a frozen budget exhaustion error carrying exact usage and configured limits. */
  constructor(usage: RecoveryBudgetUsage, limits: RecoveryBudgetLimits) {
    const frozenUsage = Object.freeze({ ...usage });
    const frozenLimits = Object.freeze({ ...limits });
    super('Derivation recovery exceeded its configured patch read budget', E_RECOVERY_BUDGET_EXHAUSTED, {
      context: { usage: frozenUsage, limits: frozenLimits },
    });
    this.usage = frozenUsage;
    this.limits = frozenLimits;
    Object.freeze(this);
  }
}
