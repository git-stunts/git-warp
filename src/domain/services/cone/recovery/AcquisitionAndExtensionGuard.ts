import ConeRecordError from '../../../errors/ConeRecordError.ts';
import RecoveryBudgetError, {
  type RecoveryBudgetLimits,
  type RecoveryBudgetUsage,
} from '../../../errors/RecoveryBudgetError.ts';
import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import { CONE_INGEST_ATTEMPTS } from '../ConeIngest.ts';
import { requireCount } from '../ConeRecordValidation.ts';
import MeteredConePatchFeed from './MeteredConePatchFeed.ts';
import RecoveryBudgetTracker, {
  type RecoveryBudgetOptions,
  validateRecoveryBudgetLimits,
} from './RecoveryBudgetTracker.ts';

/** Default finite ceiling on total writer-ref entries scanned across all attempts of one current read (#1484). */
export const DEFAULT_MAX_REF_ENTRIES_SCANNED = 65_536;

/** Optional bounds configuring one cumulative `AcquisitionAndExtensionGuard` (#1484). */
export type AcquisitionAndExtensionGuardOptions = RecoveryBudgetLimits & Readonly<{
  readonly maxAttempts?: number;
  readonly maxRefEntriesScanned?: number;
}>;

/** Cumulative internal usage tracked across all attempts of one current-read acquisition (#1484). */
export type AcquisitionAndExtensionUsage = RecoveryBudgetUsage & Readonly<{
  readonly attempts: number;
  readonly refEntriesScanned: number;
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
  readonly #recoveryLimits: RecoveryBudgetLimits;
  readonly #tracker = new RecoveryBudgetTracker();
  #attempts = 0;
  #refEntriesScanned = 0;

  constructor(options: AcquisitionAndExtensionGuardOptions = {}) {
    this.maxAttempts = requireAttempts(options.maxAttempts);
    this.maxRefEntriesScanned = requireRefScanLimit(options.maxRefEntriesScanned);
    this.#recoveryLimits = validateRecoveryBudgetLimits(options);
    Object.freeze(this);
  }

  /** Frozen snapshot of all cumulative attempts, ref scans, and patch reads consumed so far. */
  snapshot(): AcquisitionAndExtensionUsage {
    return Object.freeze({
      ...this.#tracker.snapshot(),
      attempts: this.#attempts,
      refEntriesScanned: this.#refEntriesScanned,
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
  if (!Number.isSafeInteger(attempts) || attempts < 1) {
    throw new ConeRecordError('Acquisition guard maxAttempts must be a positive integer', {
      context: { field: 'maxAttempts', value: attempts },
    });
  }
  return attempts;
}

function requireRefScanLimit(value: number | undefined): number {
  const limit = value ?? DEFAULT_MAX_REF_ENTRIES_SCANNED;
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new ConeRecordError('Acquisition guard maxRefEntriesScanned must be a non-negative integer', {
      context: { field: 'maxRefEntriesScanned', value: limit },
    });
  }
  return limit;
}
