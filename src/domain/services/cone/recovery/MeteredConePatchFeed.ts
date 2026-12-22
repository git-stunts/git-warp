import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import type {
  RecoveryBudgetLimits,
  RecoveryBudgetUsage,
} from '../../../errors/RecoveryBudgetError.ts';
import type { EventId } from '../../../utils/EventId.ts';
import ConePatchFeedPort, {
  type ConeAncestryRange,
  type ConeNewestFirstWalk,
  type ConePatchRange,
  type ConePatchVisitRange,
  type WriterTipsOptions,
} from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecoveryObstruction from '../ConeRecoveryObstruction.ts';
import type ConeWriterDivergedObstruction from '../ConeWriterDivergedObstruction.ts';
import type ConeWriterPatches from '../ConeWriterPatches.ts';
import RecoveryBudgetTracker, {
  type RecoveryBudgetOptions,
  validateRecoveryBudgetLimits,
} from './RecoveryBudgetTracker.ts';

/** `ConePatchFeedPort` wrapper that deterministically meters `patchesAfter` and `patchAt` calls (#1483). */
export default class MeteredConePatchFeed extends ConePatchFeedPort {
  readonly #inner: ConePatchFeedPort;
  readonly #limits: RecoveryBudgetLimits;
  readonly #tracker: RecoveryBudgetTracker;

  /** Wraps `inner` with deterministic budget enforcement and optional cumulative tracker sharing. */
  constructor(inner: ConePatchFeedPort, options: RecoveryBudgetOptions) {
    super();
    requireFeed(inner);
    this.#inner = inner;
    this.#limits = validateRecoveryBudgetLimits(options);
    this.#tracker = resolveTracker(options.tracker);
    Object.freeze(this);
  }

  /** Current usage snapshot for this metered feed. */
  usage(): RecoveryBudgetUsage {
    return this.#tracker.snapshot();
  }

  override async writerTips(lane: string, options?: WriterTipsOptions): Promise<ReadonlyMap<string, string>> {
    return options === undefined ? await this.#inner.writerTips(lane) : await this.#inner.writerTips(lane, options);
  }

  override async patchAt(lane: string, event: EventId): Promise<PatchEntry | ConeRecoveryObstruction> {
    this.#tracker.chargeResurrection(this.#limits);
    return await this.#inner.patchAt(lane, event);
  }

  override async patchesAfter(
    lane: string,
    writerId: string,
    range: ConePatchRange,
  ): Promise<ConeWriterPatches | ConeWriterDivergedObstruction> {
    return await this.#inner.patchesAfter(lane, writerId, this.#meteredRange(range, range.fromSha === null));
  }

  override async visitPatchesAfter(
    lane: string,
    writerId: string,
    range: ConePatchVisitRange,
  ): Promise<ConeWriterDivergedObstruction | null> {
    return await this.#inner.visitPatchesAfter(lane, writerId, {
      ...this.#meteredRange(range, range.fromSha === null), visit: range.visit,
    });
  }

  override async visitNewestFirst(
    lane: string,
    writerId: string,
    walk: ConeNewestFirstWalk,
  ): Promise<ConeWriterDivergedObstruction | null> {
    return await this.#inner.visitNewestFirst(lane, writerId, {
      ...this.#meteredRange({ ...walk, fromSha: null }, true), visit: walk.visit,
    });
  }

  /** `range` with its hooks charged; `guardTraverse` refuses a commit whose decode the budget cannot cover. */
  #meteredRange(range: ConePatchRange, guardTraverse: boolean): ConePatchRange {
    let pendingTraversals = 0;
    return {
      fromSha: range.fromSha,
      toSha: range.toSha,
      onBeforeTraverse: () => {
        range.onBeforeTraverse?.();
        if (guardTraverse) {
          pendingTraversals += 1;
          this.#tracker.assertCanDecode(pendingTraversals, this.#limits);
        } else {
          this.#tracker.chargeAncestryWalk(1, this.#limits);
        }
      },
      onBeforeDecode: () => {
        if (pendingTraversals > 0) {
          pendingTraversals -= 1;
        }
        range.onBeforeDecode?.();
        this.#tracker.chargeDecodes(1, this.#limits);
      },
    };
  }

  override async verifyAncestry(
    lane: string,
    writerId: string,
    range: ConeAncestryRange,
  ): Promise<ConeWriterDivergedObstruction | null> {
    return await this.#inner.verifyAncestry(lane, writerId, {
      fromSha: range.fromSha,
      toSha: range.toSha,
      onBeforeTraverse: () => {
        range.onBeforeTraverse?.();
        this.#tracker.chargeAncestryWalk(1, this.#limits);
      },
    });
  }
}

function requireFeed(inner: ConePatchFeedPort): void {
  if (!(inner instanceof ConePatchFeedPort)) {
    throw new ConeRecordError('MeteredConePatchFeed requires a ConePatchFeedPort', {
      code: 'E_CONE_RECORD_CORRUPT',
    });
  }
}

function resolveTracker(tracker: RecoveryBudgetTracker | undefined): RecoveryBudgetTracker {
  if (tracker === undefined) {
    return new RecoveryBudgetTracker();
  }
  if (!(tracker instanceof RecoveryBudgetTracker)) {
    throw new ConeRecordError('Recovery budget tracker must be a RecoveryBudgetTracker', {
      code: 'E_CONE_RECORD_CORRUPT',
    });
  }
  return tracker;
}
