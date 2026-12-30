import PatchEntry from '../../domain/artifacts/PatchEntry.ts';
import type GraphNode from '../../domain/entities/GraphNode.ts';
import InvalidWriterRefNamespaceError from '../../domain/errors/InvalidWriterRefNamespaceError.ts';
import PersistenceError from '../../domain/errors/PersistenceError.ts';
import SchemaUnsupportedError from '../../domain/errors/SchemaUnsupportedError.ts';
import SyncError from '../../domain/errors/SyncError.ts';
import ConeWriterDivergedObstruction from '../../domain/services/cone/ConeWriterDivergedObstruction.ts';
import ConeWriterPatches from '../../domain/services/cone/ConeWriterPatches.ts';
import ConeRecoveryObstruction from '../../domain/services/cone/ConeRecoveryObstruction.ts';
import type { EventId } from '../../domain/utils/EventId.ts';
import GitLogParser, { COMMIT_LOG_FORMAT } from '../../domain/services/GitLogParser.ts';
import type WarpStream from '../../domain/stream/WarpStream.ts';
import type Patch from '../../domain/types/Patch.ts';
import { buildWritersPrefix, parseWriterIdFromRef } from '../../domain/utils/RefLayout.ts';
import type CommitMessageCodecPort from '../../ports/CommitMessageCodecPort.ts';
import type { PatchCommitMessage } from '../../ports/CommitMessageCodecPort.ts';
import type { CommitLogChunk, LogNodesOptions, NodeInfo } from '../../ports/CommitPort.ts';
import ConePatchFeedPort, {
  type ConeAncestryRange,
  type ConeNewestFirstWalk,
  type ConePatchRange,
  type ConePatchVisitRange,
  type WriterTipsOptions,
} from '../../ports/ConePatchFeedPort.ts';
import { toGitError, wrapGitError } from './gitErrorClassification.ts';

/** The history surface the feed reads: every writer tip in one listing and one bulk log per range. */
export type ConeFeedHistory = {
  getNodeInfo(sha: string): Promise<NodeInfo>;
  readRefTargets(prefix: string, options?: WriterTipsOptions): Promise<ReadonlyMap<string, string>>;
  logNodesStream(options: LogNodesOptions): Promise<WarpStream<CommitLogChunk>>;
};

/** Decodes a patch payload from its commit message's locator. */
export type ConeFeedJournal = {
  readPatch(message: PatchCommitMessage): Promise<Patch>;
};

type PendingPatch = { readonly sha: string; readonly message: PatchCommitMessage };

/**
 * Reads unfolded writer ranges for cone ingest.
 *
 * Every writer tip of a lane comes from one ref listing.
 * A range `(fromSha, toSha]` costs one `git log --first-parent fromSha..toSha`
 * for all of its commit metadata, then one payload read per patch; history
 * at or below `fromSha` is neither listed nor decoded. When `toSha` does not
 * descend from `fromSha` the walk reaches the chain root instead, which is
 * reported as a divergence. Recovery reads one identified commit and its
 * payload, validating lane and event identity without walking ancestors.
 */
export default class GitConePatchFeedAdapter extends ConePatchFeedPort {
  readonly #history: ConeFeedHistory;
  readonly #journal: ConeFeedJournal;
  readonly #messages: CommitMessageCodecPort;

  constructor(options: {
    readonly history: ConeFeedHistory;
    readonly journal: ConeFeedJournal;
    readonly commitMessageCodec: CommitMessageCodecPort;
  }) {
    super();
    this.#history = options.history;
    this.#journal = options.journal;
    this.#messages = options.commitMessageCodec;
  }

  override async writerTips(lane: string, options?: WriterTipsOptions): Promise<ReadonlyMap<string, string>> {
    return await GitConePatchFeedAdapter.writerTips(this.#history, lane, options);
  }

  /** Lists writer references without opening their patch metadata or payloads; refuses malformed/foreign refs (#1484). */
  static async writerTips(
    history: Pick<ConeFeedHistory, 'readRefTargets'>,
    lane: string,
    options?: WriterTipsOptions,
  ): Promise<ReadonlyMap<string, string>> {
    const prefix = buildWritersPrefix(lane);
    const tips = new Map<string, string>();
    const targets = options === undefined ? await history.readRefTargets(prefix) : await history.readRefTargets(prefix, options);
    for (const [ref, tip] of targets) {
      tips.set(requireLaneWriterId({ lane, prefix, ref, tip }), tip);
    }
    return tips;
  }

  override async patchAt(lane: string, event: EventId): Promise<PatchEntry | ConeRecoveryObstruction> {
    try {
      const message = await this.#messageAt(lane, event);
      if (message instanceof ConeRecoveryObstruction) {
        return message;
      }
      const patch = await this.#journal.readPatch(message);
      if (patch.writer !== event.writerId || patch.lamport !== event.lamport) {
        return new ConeRecoveryObstruction(event, 'inconsistent');
      }
      return new PatchEntry({ patch, sha: event.patchSha });
    } catch (raw) {
      requireUnreadable(raw);
      return new ConeRecoveryObstruction(event, 'unavailable');
    }
  }

  async #messageAt(lane: string, event: EventId): Promise<PatchCommitMessage | ConeRecoveryObstruction> {
    const node = await this.#history.getNodeInfo(event.patchSha);
    if (!matchesNode(node, event, this.#messages)) {
      return new ConeRecoveryObstruction(event, 'inconsistent');
    }
    const message = this.#messages.decodePatch(node.message);
    return matchesMessage(message, lane, event) ? message : new ConeRecoveryObstruction(event, 'inconsistent');
  }

  override async patchesAfter(
    lane: string,
    writerId: string,
    range: ConePatchRange,
  ): Promise<ConeWriterPatches | ConeWriterDivergedObstruction> {
    const entries: PatchEntry[] = [];
    const diverged = await this.visitPatchesAfter(lane, writerId, {
      ...range,
      visit: (entry) => {
        entries.push(entry);
        return Promise.resolve(true);
      },
    });
    return diverged ?? new ConeWriterPatches(writerId, entries);
  }

  /** Lists the commit metadata of the whole range first, then reads each payload as the visit reaches it. */
  override async visitPatchesAfter(
    lane: string,
    writerId: string,
    range: ConePatchVisitRange,
  ): Promise<ConeWriterDivergedObstruction | null> {
    const walk = this.#walk(await this.#chain(range), { lane, writerId, ...range });
    if (walk.end !== range.fromSha && range.fromSha !== null) {
      return await this.#diverged(writerId, { ...range, fromSha: range.fromSha });
    }
    await this.#visitPending(walk.pending.reverse(), writerId, range);
    return null;
  }

  /** Decodes and visits one patch at a time; no decoded patch outlives its visit here. */
  async #visitPending(pendingList: readonly PendingPatch[], writerId: string, range: ConePatchVisitRange): Promise<void> {
    for (const pending of pendingList) {
      range.onBeforeDecode?.();
      if (!await range.visit(new PatchEntry({ patch: await this.#readPatch(pending, writerId), sha: pending.sha }))) {
        return;
      }
    }
  }

  /** Streams the log, so neither commits nor patches behind the last visit are read, and none are kept. */
  override async visitNewestFirst(
    lane: string,
    writerId: string,
    walk: ConeNewestFirstWalk,
  ): Promise<ConeWriterDivergedObstruction | null> {
    const stream = await this.#history.logNodesStream({
      ref: walk.toSha,
      format: COMMIT_LOG_FORMAT,
      firstParent: true,
    });
    let expectedSha = walk.toSha;
    for await (const node of new GitLogParser().parse(stream)) {
      const entry = await this.#consumeStreamedNode(node, { lane, writerId, expectedSha, walk });
      const parent = node.parents[0];
      if (entry === null || !await walk.visit(entry) || parent === undefined) {
        break;
      }
      expectedSha = parent;
    }
    return null;
  }

  async #consumeStreamedNode(
    node: GraphNode,
    step: Readonly<{
      readonly lane: string;
      readonly writerId: string;
      readonly expectedSha: string;
      readonly walk: ConeNewestFirstWalk;
    }>,
  ): Promise<PatchEntry | null> {
    if (node.sha !== step.expectedSha || this.#messages.detectKind(node.message) !== 'patch') {
      return null;
    }
    step.walk.onBeforeTraverse?.();
    const message = this.#patchMessage(node, step);
    step.walk.onBeforeDecode?.();
    const patch = await this.#readPatch({ sha: node.sha, message }, step.writerId);
    return new PatchEntry({ patch, sha: node.sha });
  }

  override async verifyAncestry(
    lane: string,
    writerId: string,
    range: ConeAncestryRange,
  ): Promise<ConeWriterDivergedObstruction | null> {
    if (range.fromSha === range.toSha) {
      return null;
    }
    const chain = await this.#chainOrNullOnMissingRevision(range);
    return chain !== null && this.#walk(chain, { lane, writerId, ...range }).end === range.fromSha
      ? null
      : await this.#diverged(writerId, range);
  }

  /**
   * The chain does not extend the folded commit. A commit that the repository does not hold
   * can also be below the cut of a shallow clone (#1677), and Git gives an empty log for both.
   * So the whole chain is read then, and that read raises a `ShallowHistoryError` at a cut.
   */
  async #diverged(writerId: string, range: ConeAncestryRange): Promise<ConeWriterDivergedObstruction> {
    if (!await this.#holds(range.fromSha)) {
      await this.#chain({ ...range, fromSha: null });
    }
    return new ConeWriterDivergedObstruction({ writerId, foldedSha: range.fromSha, tipSha: range.toSha });
  }

  async #holds(sha: string): Promise<boolean> {
    try {
      await this.#history.getNodeInfo(sha);
      return true;
    } catch (raw) {
      if (isMissingRevisionError(raw)) {
        return false;
      }
      throw raw;
    }
  }

  async #chainOrNullOnMissingRevision(range: ConeAncestryRange): Promise<Map<string, GraphNode> | null> {
    try {
      return await this.#chain(range);
    } catch (raw) {
      if (isMissingRevisionError(raw)) {
        return null;
      }
      throw raw;
    }
  }

  async #chain(range: ConePatchRange): Promise<Map<string, GraphNode>> {
    const stream = await this.#history.logNodesStream({
      ref: range.toSha,
      format: COMMIT_LOG_FORMAT,
      firstParent: true,
      ...(range.fromSha === null ? {} : { stopAt: range.fromSha }),
    });
    const chain = new Map<string, GraphNode>();
    for await (const node of new GitLogParser().parse(stream)) {
      if (this.#endsNullRange(range, node)) {
        break;
      }
      range.onBeforeTraverse?.();
      chain.set(node.sha, node);
    }
    return chain;
  }

  #endsNullRange(range: ConePatchRange, node: GraphNode): boolean {
    return range.fromSha === null && this.#messages.detectKind(node.message) !== 'patch';
  }

  /** Walks first parents from the tip; `end` is where the walk stopped. */
  #walk(
    chain: ReadonlyMap<string, GraphNode>,
    range: { readonly lane: string; readonly writerId: string; readonly fromSha: string | null; readonly toSha: string },
  ): { readonly pending: PendingPatch[]; readonly end: string | null } {
    const pending: PendingPatch[] = [];
    let current: string | null = range.toSha;
    for (let node = this.#patchNode(chain, current, range); node !== null; node = this.#patchNode(chain, current, range)) {
      pending.push({ sha: node.sha, message: this.#patchMessage(node, range) });
      current = node.parents[0] ?? null;
    }
    return { pending, end: current };
  }

  /** The patch commit at `sha` inside the range, or null where the walk stops. */
  #patchNode(
    chain: ReadonlyMap<string, GraphNode>,
    sha: string | null,
    range: { readonly fromSha: string | null },
  ): GraphNode | null {
    const node = sha === null || sha === range.fromSha ? undefined : chain.get(sha);
    return node !== undefined && this.#messages.detectKind(node.message) === 'patch' ? node : null;
  }

  #patchMessage(node: GraphNode, range: { readonly lane: string; readonly writerId: string }): PatchCommitMessage {
    const message = this.#messages.decodePatch(node.message);
    if (node.parents.length > 1 || message.graph !== range.lane || message.writer !== range.writerId) {
      throw historyError(`Patch history of ${range.lane}/${range.writerId} is non-linear or crosses its identity`, range);
    }
    return message;
  }

  async #readPatch(pending: PendingPatch, writerId: string): Promise<Patch> {
    const patch = await this.#journal.readPatch(pending.message);
    if (patch.writer !== writerId || patch.lamport !== pending.message.lamport) {
      throw historyError(`Patch payload ${pending.sha} contradicts its history trailer`, { writerId });
    }
    return patch;
  }
}

/** A retired patch is readable and refused, so its refusal must not become an obstruction that reports it missing (#1433). */
function requireUnreadable(raw: unknown): void {
  if (raw instanceof SchemaUnsupportedError) {
    throw raw;
  }
}

function matchesNode(node: NodeInfo, event: EventId, messages: CommitMessageCodecPort): boolean {
  return node.sha === event.patchSha && node.parents.length <= 1 && messages.detectKind(node.message) === 'patch';
}

function matchesMessage(message: PatchCommitMessage, lane: string, event: EventId): boolean {
  return message.graph === lane && message.writer === event.writerId && message.lamport === event.lamport;
}

function requireLaneWriterId(entry: Readonly<{ readonly lane: string; readonly prefix: string; readonly ref: string; readonly tip: string }>): string {
  const writerId = entry.ref.startsWith(entry.prefix) ? parseWriterIdFromRef(entry.ref) : null;
  if (writerId === null || entry.tip.length === 0) {
    throw new InvalidWriterRefNamespaceError(entry.lane, entry.ref);
  }
  return writerId;
}

function isMissingRevisionError(raw: unknown): boolean {
  if (!(raw instanceof Error)) {
    return false;
  }
  const classified = raw instanceof PersistenceError ? raw : wrapGitError(toGitError(raw));
  return classified instanceof PersistenceError && isMissingRevisionCode(classified.code);
}

function isMissingRevisionCode(code: string): boolean {
  return code === PersistenceError.E_MISSING_OBJECT || code === PersistenceError.E_REF_NOT_FOUND;
}

function historyError(message: string, context: { readonly writerId: string }): SyncError {
  return new SyncError(message, { code: 'E_SYNC_PATCH_HISTORY', context: { writerId: context.writerId } });
}
