import MintId from '../../domain/crdt/MintId.ts';
import InvalidWriterRefNamespaceError from '../../domain/errors/InvalidWriterRefNamespaceError.ts';
import ConeTipSource from '../../domain/services/cone/ConeTipSource.ts';
import { buildStrandWritersPrefix, validateWriterId } from '../../domain/utils/RefLayout.ts';
import type { ConeFeedHistory } from './GitConePatchFeedAdapter.ts';

/** The captured parent and braid tips plus this strand's current writer heads. */
export default class GitStrandConeTips extends ConeTipSource {
  readonly #graph: string;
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
    this.#graph = fields.graph;
    this.#strandId = fields.strandId;
    this.#writers = buildStrandWritersPrefix(fields.graph, fields.strandId);
    this.#history = fields.history;
    this.#readPinnedTips = fields.readPinnedTips;
    Object.freeze(this);
  }

  override async tips(): Promise<ReadonlyMap<string, string>> {
    const tips = new Map(await this.#readPinnedTips());
    for (const [ref, head] of await this.#history.readRefTargets(this.#writers)) {
      const writer = requireStrandWriterId({ graph: this.#graph, prefix: this.#writers, ref, head });
      tips.set(MintId.strand(writer, this.#strandId).encode(), head);
    }
    return tips;
  }
}

/** Validates a strand writer ref entry under `prefix` and returns its writer ID (#1484). */
export function requireStrandWriterId(
  entry: Readonly<{ readonly graph: string; readonly prefix: string; readonly ref: string; readonly head: string }>,
): string {
  if (!entry.ref.startsWith(entry.prefix) || entry.head.length === 0) {
    throw new InvalidWriterRefNamespaceError(entry.graph, entry.ref);
  }
  const writer = entry.ref.slice(entry.prefix.length);
  try {
    validateWriterId(writer);
  } catch {
    throw new InvalidWriterRefNamespaceError(entry.graph, entry.ref);
  }
  return writer;
}
