import type ConeWriterDivergedObstruction from '../domain/services/cone/ConeWriterDivergedObstruction.ts';
import type ConeWriterPatches from '../domain/services/cone/ConeWriterPatches.ts';
import type ConeRecoveryObstruction from '../domain/services/cone/ConeRecoveryObstruction.ts';
import type PatchEntry from '../domain/artifacts/PatchEntry.ts';
import type { EventId } from '../domain/utils/EventId.ts';

/**
 * The largest `maxEntries` a ref-target listing accepts (#1500). It is Git's
 * `for-each-ref --count` limit, the largest signed 32-bit integer.
 */
export const MAX_REF_LISTING_ENTRIES = 2_147_483_647;

/** Optional enumeration cap for `writerTips` ref-target listings (#1484); at most `MAX_REF_LISTING_ENTRIES`. */
export type WriterTipsOptions = Readonly<{
  readonly maxEntries?: number;
}>;

/** Range arguments for reading a writer's patch suffix, with optional pre-traverse/decode hooks (#1039, #1483, #1484). */
export type ConePatchRange = Readonly<{
  readonly fromSha: string | null;
  readonly toSha: string;
  readonly onBeforeTraverse?: () => void;
  readonly onBeforeDecode?: () => void;
  readonly newestFirstUntil?: (entry: PatchEntry) => boolean;
}>;

/** Range arguments for first-parent writer-chain ancestry verification (#1484). */
export type ConeAncestryRange = Readonly<{
  readonly fromSha: string;
  readonly toSha: string;
  readonly onBeforeTraverse?: () => void;
}>;

/**
 * Supplies the patches a cone basis has not folded yet (#1039).
 *
 * An implementation reads each writer's new range with one bulk history
 * read and decodes each patch once; it never walks history it does not
 * return.
 */
export default abstract class ConePatchFeedPort {
  /** Reads exactly one patch by event identity for bounded value recovery; never walks its ancestors. */
  abstract patchAt(_lane: string, _event: EventId): Promise<PatchEntry | ConeRecoveryObstruction>;

  /** Every writer chain tip of the lane, by writer id. */
  abstract writerTips(_lane: string, _options?: WriterTipsOptions): Promise<ReadonlyMap<string, string>>;

  /**
   * The patches of `writerId` after `fromSha` (null: from the chain start)
   * up to and including `toSha`, oldest first, or the divergence that
   * stops them when `toSha` does not descend from `fromSha`.
   */
  abstract patchesAfter(
    _lane: string,
    _writerId: string,
    _range: ConePatchRange,
  ): Promise<ConeWriterPatches | ConeWriterDivergedObstruction>;

  /**
   * Verifies that `toSha` descends from `fromSha` along `writerId`'s first-parent chain
   * without decoding patch payloads; returns `ConeWriterDivergedObstruction` otherwise (#1484).
   */
  abstract verifyAncestry(
    _lane: string,
    _writerId: string,
    _range: ConeAncestryRange,
  ): Promise<ConeWriterDivergedObstruction | null>;
}
