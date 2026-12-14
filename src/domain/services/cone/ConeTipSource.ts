import type { WriterTipsOptions } from '../../../ports/ConePatchFeedPort.ts';

/** Result of sampling writer tips along with mutable owned tips and actual ref entries scanned (#1484). */
export type ConeTipSample = Readonly<{
  readonly tips: ReadonlyMap<string, string>;
  readonly ownedTips: ReadonlyMap<string, string>;
  readonly scannedRefs: number;
}>;

/**
 * Supplies the writer tips a strand's cone basis folds up to (#1039): the
 * strand's base frontier plus the heads of the strand's own writer chains.
 */
export default abstract class ConeTipSource {
  /** Per writer, the patch the strand basis must fold up to. */
  abstract tips(): Promise<ReadonlyMap<string, string>>;

  /** Samples tips together with owned mutable tips and ref-scan count (#1484). */
  async sampleTips(_options?: WriterTipsOptions): Promise<ConeTipSample> {
    const tips = await this.tips();
    return { tips, ownedTips: tips, scannedRefs: tips.size };
  }
}
