import type ConePatchFeedPort from '../../../ports/ConePatchFeedPort.ts';
import type { WriterTipsOptions } from '../../../ports/ConePatchFeedPort.ts';
import ConeBasis from './ConeBasis.ts';
import ConeBasisHead from './ConeBasisHead.ts';
import ConeBasisScope from './ConeBasisScope.ts';

/** A lane's own basis: every writer chain of the lane, folded to its tip; it starts empty. */
export default class LaneConeScope extends ConeBasisScope {
  readonly head: ConeBasisHead;

  constructor(lane: string) {
    super();
    this.head = ConeBasisHead.forLane(lane);
    Object.freeze(this);
  }

  override async tips(feed: ConePatchFeedPort, options?: WriterTipsOptions): Promise<ReadonlyMap<string, string>> {
    return options === undefined ? await feed.writerTips(this.head.lane) : await feed.writerTips(this.head.lane, options);
  }

  override seed(): Promise<ConeBasis> {
    return Promise.resolve(ConeBasis.empty());
  }
}
