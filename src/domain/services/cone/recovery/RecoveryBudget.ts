import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import WarpError from '../../../errors/WarpError.ts';
import type { EventId } from '../../../utils/EventId.ts';
import ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecoveryObstruction from '../ConeRecoveryObstruction.ts';
import type ConeWriterDivergedObstruction from '../ConeWriterDivergedObstruction.ts';
import ConeWriterPatches from '../ConeWriterPatches.ts';

/** Error code raised when a derivation or incremental extension exceeds its patch-read budget. */
export const E_RECOVERY_BUDGET_EXHAUSTED = 'E_RECOVERY_BUDGET_EXHAUSTED';

/** Deterministic upper bounds on patch decodes and resurrection reads for a recovery run. */
export type RecoveryBudgetLimits = Readonly<{
  readonly maxPatchDecodes?: number;
  readonly maxResurrectionReads?: number;
  readonly maxTotalPatchReads?: number;
}>;

/** Exact patch-read usage consumed during a metered recovery run. */
export type RecoveryBudgetUsage = Readonly<{
  readonly patchDecodes: number;
  readonly resurrectionReads: number;
  readonly totalPatchReads: number;
}>;

/** Options configuring budget enforcement, optionally sharing a cumulative tracker across steps. */
export type RecoveryBudgetOptions = RecoveryBudgetLimits & Readonly<{
  readonly tracker?: RecoveryBudgetTracker;
}>;

/** Typed obstruction raised fail-closed when a derivation exceeds its configured read budget. */
export class RecoveryBudgetError extends WarpError {
  readonly usage: RecoveryBudgetUsage;
  readonly limits: RecoveryBudgetLimits;

  /** Constructs a budget exhaustion error carrying exact usage and configured limits. */
  constructor(usage: RecoveryBudgetUsage, limits: RecoveryBudgetLimits) {
    super('Derivation recovery exceeded its configured patch read budget', E_RECOVERY_BUDGET_EXHAUSTED, {
      context: { usage, limits },
    });
    this.usage = Object.freeze({ ...usage });
    this.limits = Object.freeze({ ...limits });
  }
}

/** Mutable counter shared across one or more metered recovery steps to enforce cumulative bounds. */
export class RecoveryBudgetTracker {
  #patchDecodes = 0;
  #resurrectionReads = 0;

  /** Snapshot of all patch decodes and resurrection reads consumed so far. */
  snapshot(): RecoveryBudgetUsage {
    return Object.freeze({
      patchDecodes: this.#patchDecodes,
      resurrectionReads: this.#resurrectionReads,
      totalPatchReads: this.#patchDecodes + this.#resurrectionReads,
    });
  }

  /** Charges `count` decoded patches and throws if any limit is exceeded. */
  chargeDecodes(count: number, limits: RecoveryBudgetLimits): void {
    this.#patchDecodes += count;
    enforceLimits(this.snapshot(), limits);
  }

  /** Charges one direct `patchAt` resurrection read and throws if any limit is exceeded. */
  chargeResurrection(limits: RecoveryBudgetLimits): void {
    this.#resurrectionReads += 1;
    enforceLimits(this.snapshot(), limits);
  }
}

/** `ConePatchFeedPort` wrapper that deterministically meters `patchesAfter` and `patchAt` calls. */
export class MeteredConePatchFeed extends ConePatchFeedPort {
  readonly #inner: ConePatchFeedPort;
  readonly #limits: RecoveryBudgetLimits;
  readonly #tracker: RecoveryBudgetTracker;

  /** Wraps `inner` with deterministic budget enforcement. */
  constructor(inner: ConePatchFeedPort, options: RecoveryBudgetOptions) {
    super();
    validateLimits(options);
    this.#inner = inner;
    this.#limits = extractLimits(options);
    this.#tracker = options.tracker ?? new RecoveryBudgetTracker();
  }

  /** Current usage snapshot for this metered feed. */
  usage(): RecoveryBudgetUsage {
    return this.#tracker.snapshot();
  }

  override async writerTips(lane: string): Promise<ReadonlyMap<string, string>> {
    return await this.#inner.writerTips(lane);
  }

  override async patchAt(lane: string, event: EventId): Promise<PatchEntry | ConeRecoveryObstruction> {
    this.#tracker.chargeResurrection(this.#limits);
    return await this.#inner.patchAt(lane, event);
  }

  override async patchesAfter(
    lane: string,
    writerId: string,
    range: { readonly fromSha: string | null; readonly toSha: string },
  ): Promise<ConeWriterPatches | ConeWriterDivergedObstruction> {
    const result = await this.#inner.patchesAfter(lane, writerId, range);
    if (result instanceof ConeWriterPatches) {
      this.#tracker.chargeDecodes(result.entries.length, this.#limits);
    }
    return result;
  }
}

function extractLimits(options: RecoveryBudgetLimits): RecoveryBudgetLimits {
  return Object.freeze({
    ...(options.maxPatchDecodes === undefined ? {} : { maxPatchDecodes: options.maxPatchDecodes }),
    ...(options.maxResurrectionReads === undefined ? {} : { maxResurrectionReads: options.maxResurrectionReads }),
    ...(options.maxTotalPatchReads === undefined ? {} : { maxTotalPatchReads: options.maxTotalPatchReads }),
  });
}

function validateLimits(limits: RecoveryBudgetLimits): void {
  requireOptionalLimit(limits.maxPatchDecodes, 'maxPatchDecodes');
  requireOptionalLimit(limits.maxResurrectionReads, 'maxResurrectionReads');
  requireOptionalLimit(limits.maxTotalPatchReads, 'maxTotalPatchReads');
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
