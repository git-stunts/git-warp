import ConeRecordError from '../../../errors/ConeRecordError.ts';
import RecoveryBudgetError, {
  type RecoveryBudgetLimits,
  type RecoveryBudgetUsage,
} from '../../../errors/RecoveryBudgetError.ts';
import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import { CONE_INGEST_ATTEMPTS } from '../ConeIngest.ts';
import { requireCount } from '../ConeRecordValidation.ts';
import { MAX_REF_LISTING_ENTRIES } from '../RefListingLimit.ts';
import MeteredConePatchFeed from './MeteredConePatchFeed.ts';
import RecoveryBudgetTracker, {
  type RecoveryBudgetOptions,
  validateRecoveryBudgetLimits,
} from './RecoveryBudgetTracker.ts';

/** Default finite ceiling on total writer-ref entries scanned across all attempts of one current read (#1484). */
export const DEFAULT_MAX_REF_ENTRIES_SCANNED = 65_536;

/**
 * The largest `maxRefEntriesScanned` a guard accepts (#1500). A current read asks each
 * ref-target listing for one entry more than the remaining allowance, and that request
 * must fit `MAX_REF_LISTING_ENTRIES`.
 */
export const MAX_REF_ENTRIES_SCANNED = MAX_REF_LISTING_ENTRIES - 1;

/** Default finite ceiling on total base-history entries traversed during older-watermark lookup (#1484). */
export const DEFAULT_MAX_BASE_HISTORY_WALK_ENTRIES = 256;

/** Optional bounds configuring one cumulative `AcquisitionAndExtensionGuard` (#1484). */
export type AcquisitionAndExtensionGuardOptions = RecoveryBudgetLimits & Readonly<{
  readonly maxAttempts?: number;
  readonly maxRefEntriesScanned?: number;
  readonly maxBaseHistoryWalkEntries?: number;
}>;

/** Cumulative internal usage tracked across all attempts of one current-read acquisition (#1484). */
export type AcquisitionAndExtensionUsage = RecoveryBudgetUsage & Readonly<{
  readonly attempts: number;
  readonly refEntriesScanned: number;
  readonly baseHistoryWalkEntries: number;
}>;

/**
 * Cumulative internal bound governing one current-read acquisition and any
 * incremental coverage extension retries (#1484). One instance is created per
 * current read and is never reset across retries, keeping internal retry and
 * extension accounting strictly separate from `OpticReceipt.records` and `bytes`.
 */
export default class AcquisitionAndExtensionGuard {
  readonly maxAttempts: number;
  readonly maxRefEntriesScanned: number;
  readonly maxBaseHistoryWalkEntries: number;
  readonly #recoveryLimits: RecoveryBudgetLimits;
  readonly #tracker = new RecoveryBudgetTracker();
  #attempts = 0;
  #refEntriesScanned = 0;
  #baseHistoryWalkEntries = 0;

  constructor(options: AcquisitionAndExtensionGuardOptions = {}) {
    this.maxAttempts = requireAttempts(options.maxAttempts);
    this.maxRefEntriesScanned = requireRefScanLimit(options.maxRefEntriesScanned);
    this.maxBaseHistoryWalkEntries = requireGuardLimit(
      options.maxBaseHistoryWalkEntries, DEFAULT_MAX_BASE_HISTORY_WALK_ENTRIES, 'maxBaseHistoryWalkEntries',
    );
    this.#recoveryLimits = validateRecoveryBudgetLimits(options);
    Object.freeze(this);
  }

  /** Frozen snapshot of all cumulative attempts, ref scans, history walks, and patch reads consumed so far. */
  snapshot(): AcquisitionAndExtensionUsage {
    return Object.freeze({
      ...this.#tracker.snapshot(),
      attempts: this.#attempts,
      refEntriesScanned: this.#refEntriesScanned,
      baseHistoryWalkEntries: this.#baseHistoryWalkEntries,
    });
  }

  /** Consumes one acquisition attempt; returns false once `maxAttempts` has been reached. */
  beginAttempt(): boolean {
    if (this.#attempts >= this.maxAttempts) {
      return false;
    }
    this.#attempts += 1;
    return true;
  }

  /** Remaining writer-ref scan allowance before `maxRefEntriesScanned` is exceeded (#1484). */
  remainingRefScanAllowance(): number {
    return Math.max(0, this.maxRefEntriesScanned - this.#refEntriesScanned);
  }

  /** Charges `entryCount` scanned writer-ref entries and fails closed once `maxRefEntriesScanned` is exceeded. */
  chargeRefScan(entryCount: number): void {
    const count = requireCount(entryCount, 'entryCount');
    this.#refEntriesScanned += count;
    if (this.#refEntriesScanned > this.maxRefEntriesScanned) {
      throw new RecoveryBudgetError(
        { ...this.#tracker.snapshot(), refEntriesScanned: this.#refEntriesScanned },
        { ...this.#recoveryLimits, maxRefEntriesScanned: this.maxRefEntriesScanned },
      );
    }
  }

  /** Charges `entryCount` base-history walk entries and fails closed once `maxBaseHistoryWalkEntries` is exceeded. */
  chargeBaseHistoryWalk(entryCount: number): void {
    const count = requireCount(entryCount, 'entryCount');
    this.#baseHistoryWalkEntries += count;
    if (this.#baseHistoryWalkEntries > this.maxBaseHistoryWalkEntries) {
      throw new RecoveryBudgetError(
        { ...this.#tracker.snapshot(), baseHistoryWalkEntries: this.#baseHistoryWalkEntries },
        { ...this.#recoveryLimits, maxBaseHistoryWalkEntries: this.maxBaseHistoryWalkEntries },
      );
    }
  }

  /** Returns `RecoveryBudgetOptions` binding every derivation and extension step to this guard's shared tracker. */
  recoveryBudgetOptions(): RecoveryBudgetOptions {
    return Object.freeze({
      ...this.#recoveryLimits,
      tracker: this.#tracker,
    });
  }

  /** Wraps `feed` in a `MeteredConePatchFeed` bound to this guard's shared cumulative tracker. */
  meterFeed(feed: ConePatchFeedPort): MeteredConePatchFeed {
    return new MeteredConePatchFeed(feed, this.recoveryBudgetOptions());
  }
}

function requireAttempts(value: number | undefined): number {
  const attempts = value ?? CONE_INGEST_ATTEMPTS;
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > CONE_INGEST_ATTEMPTS) {
    throw new ConeRecordError(
      `Acquisition guard maxAttempts must be an integer between 1 and ${String(CONE_INGEST_ATTEMPTS)}`,
      { context: { field: 'maxAttempts', value: attempts } },
    );
  }
  return attempts;
}

function requireRefScanLimit(value: number | undefined): number {
  const field = 'maxRefEntriesScanned';
  const limit = requireGuardLimit(value, DEFAULT_MAX_REF_ENTRIES_SCANNED, field);
  if (limit > MAX_REF_ENTRIES_SCANNED) {
    throw new ConeRecordError(`Acquisition guard ${field} must be at most ${String(MAX_REF_ENTRIES_SCANNED)}`, {
      context: { field, value: limit, max: MAX_REF_ENTRIES_SCANNED },
    });
  }
  return limit;
}

function requireGuardLimit(value: number | undefined, fallback: number, field: string): number {
  const limit = value ?? fallback;
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new ConeRecordError(`Acquisition guard ${field} must be a non-negative integer`, {
      context: { field, value: limit },
    });
  }
  return limit;
}
