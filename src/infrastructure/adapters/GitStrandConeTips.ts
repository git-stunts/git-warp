import MintId from '../../domain/crdt/MintId.ts';
import ConeTipSource from '../../domain/services/cone/ConeTipSource.ts';
import { buildStrandWritersPrefix } from '../../domain/utils/RefLayout.ts';
import type { ConeFeedHistory } from './GitConePatchFeedAdapter.ts';

/** The captured parent and braid tips plus this strand's current writer heads. */
export default class GitStrandConeTips extends ConeTipSource {
  readonly #strandId: string;
  readonly #writers: string;
  readonly #history: Pick<ConeFeedHistory, 'readRefTargets'>;
  readonly #readPinnedTips: () => Promise<ReadonlyMap<string, string>>;

  constructor(fields: {
    readonly graph: string;
    readonly strandId: string;
    readonly history: Pick<ConeFeedHistory, 'readRefTargets'>;
    readonly readPinnedTips: () => Promise<ReadonlyMap<string, string>>;
  }) {
    super();
    this.#strandId = fields.strandId;
    this.#writers = buildStrandWritersPrefix(fields.graph, fields.strandId);
    this.#history = fields.history;
    this.#readPinnedTips = fields.readPinnedTips;
    Object.freeze(this);
  }

  override async tips(): Promise<ReadonlyMap<string, string>> {
    const tips = new Map(await this.#readPinnedTips());
    for (const [ref, head] of await this.#history.readRefTargets(this.#writers)) {
      const writer = ref.slice(this.#writers.length);
      tips.set(MintId.strand(writer, this.#strandId).encode(), head);
    }
    return tips;
  }
}
