import type ConePatchFeedPort from '../../../ports/ConePatchFeedPort.ts';
import type { WriterTipsOptions } from '../../../ports/ConePatchFeedPort.ts';
import type ConeBasis from './ConeBasis.ts';
import type ConeBasisHead from './ConeBasisHead.ts';
import type ConeObstruction from './ConeObstruction.ts';
import type { ConeTipSample } from './ConeTipSource.ts';

/**
 * What one cone ingest advances (#1039): the head its basis is published
 * under, the writer tips that basis folds up to, and the basis it starts
 * from while the head does not exist yet.
 */
export default abstract class ConeBasisScope {
  abstract readonly head: ConeBasisHead;

  /** Per writer, the patch the basis must fold up to. */
  abstract tips(feed: ConePatchFeedPort, options?: WriterTipsOptions): Promise<ReadonlyMap<string, string>>;

  /** Samples tips with owned mutable writer tips and exact ref-entries-scanned count (#1484). */
  async sampleTips(feed: ConePatchFeedPort, options?: WriterTipsOptions): Promise<ConeTipSample> {
    const tips = await this.tips(feed, options);
    return { tips, ownedTips: tips, scannedRefs: tips.size };
  }

  /** The basis to start from when nothing is published under the head yet. */
  abstract seed(feed?: ConePatchFeedPort): Promise<ConeBasis | ConeObstruction>;
}
