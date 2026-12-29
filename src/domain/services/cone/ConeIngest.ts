import SelectionDirectoryLayout from '../../retained/SelectionDirectoryLayout.ts';
import type PatchEntry from '../../artifacts/PatchEntry.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type ConePatchFeedPort from '../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../ports/ConeRecordStorePort.ts';
import type CapturedConeBasis from './CapturedConeBasis.ts';
import ConeBasis from './ConeBasis.ts';
import ConeCapturedBasisObstruction from './ConeCapturedBasisObstruction.ts';
import { extendBasisWitness } from './recovery/ConeBasisWitnessExtension.ts';
import PatchWitnessFacts from './recovery/PatchWitnessFacts.ts';
import type ConeBasisScope from './ConeBasisScope.ts';
import ConeContendedObstruction from './ConeContendedObstruction.ts';
import ConeFold from './ConeFold.ts';
import ConeFoldSession from './ConeFoldSession.ts';
import type ConeFrontier from './ConeFrontier.ts';
import ConeIngestAdvanced from './ConeIngestAdvanced.ts';
import ConeIngestCurrent from './ConeIngestCurrent.ts';
import ConeIngestObstructed from './ConeIngestObstructed.ts';
import type ConeIngestOutcome from './ConeIngestOutcome.ts';
import ConeObstruction from './ConeObstruction.ts';
import ConeOwnedReferenceMark from './ConeOwnedReferenceMark.ts';
import ConeOwnedReferenceObstruction from './ConeOwnedReferenceObstruction.ts';
import ConeWriterPosition from './ConeWriterPosition.ts';
import type StoredConeBasis from './StoredConeBasis.ts';
import type ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';
import ReferenceAdmissionStep from '../ReferenceAdmissionStep.ts';

/** Publication attempts before an advance reports contention. */
export const CONE_INGEST_ATTEMPTS = 4;

/**
 * The base-history walk charge of an ingest (#1501): it counts nothing and
 * never refuses. The walk that looks for a legacy watermark in a stored base
 * writer therefore has no entry budget of its own, and
 * `maxBaseHistoryWalkEntries` is never charged for it.
 *
 * The only bound on the walk is one that the feed in use enforces. The feed
 * given to the constructor, which `foldCommitted()` and an `advance()` with no
 * override use, is normally unmetered; the walk can then read a whole base
 * writer chain, as a from-empty ingest of the same history does. When
 * `advance()` receives a metered feed, that feed counts each walked patch as
 * a patch decode, so `maxPatchDecodes` and `maxTotalPatchReads` bound it.
 * The maintainer's ruling on #1512 keeps this walk complete, so that the
 * result equals a from-empty ingest. The walk keeps no patch it reads, so its
 * length costs reads, not decoded patches in memory.
 */
const noBaseHistoryWalkBudget: (entryCount: number) => void = () => undefined;

type Progress = {
  readonly frontier: ConeFrontier;
  readonly folded: number;
  readonly ownedReferences: ConeOwnedReferenceMark;
  /** What the witness needs of each folded patch; the patches themselves are not kept (#1512). */
  readonly facts: PatchWitnessFacts[];
};

/**
 * Advances one cone basis to its writers' tips (#1039). The scope names the
 * basis: the lane's own, a strand's pinned base, or a strand's base plus its
 * own patches; it supplies the tips and the basis to start from.
 *
 * For each writer whose tip differs from the folded frontier, the feed lists
 * the new range once and decodes each patch once, when its fold reaches it,
 * and the patch is dropped after the fold (#1512); patches fold in writer
 * chain order, writers in id order. Bounded register caches recover selected
 * evicted values by direct patch reads when partial retirement frees slots;
 * this does not replay writer history. The new root and
 * frontier publish with compare-and-swap; a lost race re-reads the head and
 * retries. Nothing is published when any patch is obstructed. Each published
 * basis carries the owned-reference mark of what it folded (#1310), and a
 * closed advance refuses a marked basis before it reads any record.
 */
export default class ConeIngest {
  readonly #store: ConeRecordStorePort;
  readonly #feed: ConePatchFeedPort;
  readonly #scope: ConeBasisScope;
  readonly #attempts: number;
  readonly #admission: ReferenceAdmissionPolicy;
  readonly #directory: SelectionDirectoryLayout;

  constructor(options: {
    readonly directory?: SelectionDirectoryLayout;
    readonly store: ConeRecordStorePort;
    readonly feed: ConePatchFeedPort;
    readonly scope: ConeBasisScope;
    readonly attempts?: number;
    /** The injected policy of the admission step each fold runs (#819 F-8, #1313). */
    readonly admission?: ReferenceAdmissionPolicy;
  }) {
    this.#store = options.store;
    this.#feed = options.feed;
    this.#scope = options.scope;
    this.#attempts = options.attempts ?? CONE_INGEST_ATTEMPTS;
    this.#admission = ReferenceAdmissionStep.under(options.admission).policy;
    this.#directory = resolveDirectoryLayout(options.directory);
    if (!Number.isSafeInteger(this.#attempts) || this.#attempts < 1) {
      throw new ConeRecordError('Cone ingest needs at least one attempt');
    }
    Object.freeze(this);
  }

  /** Folds every patch new since the published frontier. */
  async advance(feedOverride?: ConePatchFeedPort): Promise<ConeIngestOutcome> {
    const feed = feedOverride ?? this.#feed;
    for (let attempt = 0; attempt < this.#attempts; attempt += 1) {
      const outcome = await this.#attemptAdvance(feed);
      if (outcome !== null) {
        return outcome;
      }
    }
    return new ConeIngestObstructed(new ConeContendedObstruction(this.#scope.head.lane, this.#attempts));
  }

  /** Folds exactly the authorized tips and leaves any competing live publication in place. */
  async advanceCaptured(capture: CapturedConeBasis, feedOverride?: ConePatchFeedPort): Promise<ConeBasis | ConeObstruction> {
    const stored = capture.seedRevision === null ? null : await this.#store.readBasisAt(this.#scope.head, capture.seedRevision);
    const start = this.#capturedStart(stored, capture.writerTips());
    if (start instanceof ConeObstruction) {
      return start;
    }
    if (!start.staleWriter && capture.matches(start.basis.frontier)) {
      return start.basis;
    }
    return await this.#foldCaptured({ capture, basis: start.basis, stored, feedOverride });
  }

  #capturedStart(
    stored: StoredConeBasis | null,
    tips: ReadonlyMap<string, string>,
  ): { readonly basis: ConeBasis; readonly staleWriter: boolean } | ConeObstruction {
    if (stored === null) {
      return { basis: ConeBasis.empty(), staleWriter: false };
    }
    const obstruction = this.#markObstruction(stored.basis);
    if (obstruction !== null) {
      return obstruction;
    }
    const staleWriter = hasRemovedWriter(stored.basis.frontier, tips);
    return { basis: staleWriter ? ConeBasis.empty() : stored.basis, staleWriter };
  }

  async #foldCaptured(run: Readonly<{
    readonly capture: CapturedConeBasis;
    readonly basis: ConeBasis;
    readonly stored: StoredConeBasis | null;
    readonly feedOverride: ConePatchFeedPort | undefined;
  }>): Promise<ConeBasis | ConeObstruction> {
    const feed = run.feedOverride ?? this.#feed;
    const session = this.#session(run.basis, feed);
    const progress = await this.#foldWriters(session, {
      basis: run.basis, behind: writersBehind(run.basis.frontier, run.capture.writerTips()), feed,
    });
    if (progress instanceof ConeObstruction) {
      return progress;
    }
    if (!run.capture.matches(progress.frontier)) {
      return new ConeCapturedBasisObstruction();
    }
    const captured = await this.#buildBasis({ start: run.basis, session, progress, feed });
    if (captured instanceof ConeObstruction) {
      return captured;
    }
    await this.#store.publishBasis(this.#scope.head, captured, run.stored);
    return captured;
  }

  /**
   * Folds one patch this clone just committed on top of `parentSha`. When the
   * basis has not folded that parent, or another fold wins the head, this
   * falls back to a full advance, which also folds the patch.
   */
  async foldCommitted(entry: PatchEntry, parentSha: string | null): Promise<ConeIngestOutcome> {
    const read = await this.#readBasis(this.#feed);
    return read instanceof ConeObstruction ? new ConeIngestObstructed(read) : await this.#foldOnto(read, { entry, parentSha });
  }

  async #foldOnto(
    { stored, basis }: { readonly stored: StoredConeBasis | null; readonly basis: ConeBasis },
    { entry, parentSha }: { readonly entry: PatchEntry; readonly parentSha: string | null },
  ): Promise<ConeIngestOutcome> {
    const folded = foldedSha(basis.frontier, entry.patch.writer);
    if (folded === entry.sha) {
      return new ConeIngestCurrent(stored, basis);
    }
    if (folded !== parentSha) {
      return await this.advance();
    }
    const session = this.#session(basis, this.#feed);
    const result = await this.#foldEntry(session, startOf(basis), entry);
    if (result instanceof ConeObstruction) {
      return new ConeIngestObstructed(result);
    }
    const published = await this.#publish({
      start: basis, session, stored, progress: result, from: basis, feed: this.#feed,
    });
    return published ?? await this.advance();
  }

  /**
   * The published basis, or the scope's seed while nothing is published under
   * its head. A basis marked as holding owned facts is refused here while
   * admission is closed (#1310), before any record is read, so no advance,
   * read or write goes on over it.
   */
  async #readBasis(feed: ConePatchFeedPort): Promise<{ readonly stored: StoredConeBasis | null; readonly basis: ConeBasis } | ConeObstruction> {
    const stored = await this.#store.readBasis(this.#scope.head);
    if (stored !== null) {
      return this.#markObstruction(stored.basis) ?? { stored, basis: stored.basis };
    }
    const seed = await this.#scope.seed(feed);
    return seed instanceof ConeObstruction ? seed : { stored: null, basis: seed };
  }

  #markObstruction(basis: ConeBasis): ConeOwnedReferenceObstruction | null {
    if (!basis.ownedReferences.holdsOwnedFacts) {
      return null;
    }
    const refusal = ReferenceAdmissionStep.under(this.#admission).refusedMark(`cone basis ${this.#scope.head.ref()}`);
    return refusal === null ? null : new ConeOwnedReferenceObstruction(refusal);
  }

  async #attemptAdvance(feed: ConePatchFeedPort): Promise<ConeIngestOutcome | null> {
    const read = await this.#readBasis(feed);
    if (read instanceof ConeObstruction) {
      return new ConeIngestObstructed(read);
    }
    const tips = await this.#scope.tips(feed);
    const start = await this.#advanceStart(read, tips, feed);
    if (start instanceof ConeObstruction) {
      return new ConeIngestObstructed(start);
    }
    const behind = writersBehind(start.basis.frontier, tips);
    if (behind.length === 0 && !start.staleWriter) {
      return new ConeIngestCurrent(read.stored, start.basis);
    }
    return await this.#foldAndPublish({ start: start.basis, stored: read.stored, from: read.basis, behind, feed });
  }

  async #advanceStart(
    read: { readonly stored: StoredConeBasis | null; readonly basis: ConeBasis },
    tips: ReadonlyMap<string, string>,
    feed: ConePatchFeedPort,
  ): Promise<{ readonly basis: ConeBasis; readonly staleWriter: boolean } | ConeObstruction> {
    if (read.stored === null || !hasRemovedWriter(read.basis.frontier, tips)) {
      return { basis: read.basis, staleWriter: false };
    }
    const seed = await this.#scope.seed(feed);
    return seed instanceof ConeObstruction ? seed : { basis: seed, staleWriter: true };
  }

  async #foldAndPublish(run: {
    readonly start: ConeBasis;
    readonly stored: StoredConeBasis | null;
    readonly from: ConeBasis;
    readonly behind: ReadonlyArray<readonly [string, string]>;
    readonly feed: ConePatchFeedPort;
  }): Promise<ConeIngestOutcome | null> {
    const session = this.#session(run.start, run.feed);
    const progress = await this.#foldWriters(session, { basis: run.start, behind: run.behind, feed: run.feed });
    if (progress instanceof ConeObstruction) {
      return new ConeIngestObstructed(progress);
    }
    return await this.#publish({
      start: run.start, session, stored: run.stored, progress, from: run.from, feed: run.feed,
    });
  }

  async #foldWriters(
    session: ConeFoldSession,
    batch: Readonly<{
      readonly basis: ConeBasis;
      readonly behind: ReadonlyArray<readonly [string, string]>;
      readonly feed: ConePatchFeedPort;
    }>,
  ): Promise<Progress | ConeObstruction> {
    let progress = startOf(batch.basis);
    for (const [writerId, tipSha] of batch.behind) {
      const next = await this.#foldWriter(session, progress, { writerId, tipSha, feed: batch.feed });
      if (next instanceof ConeObstruction) {
        return next;
      }
      progress = next;
    }
    return progress;
  }

  async #foldWriter(
    session: ConeFoldSession,
    progress: Progress,
    writer: { readonly writerId: string; readonly tipSha: string; readonly feed: ConePatchFeedPort },
  ): Promise<Progress | ConeObstruction> {
    const fromSha = foldedSha(progress.frontier, writer.writerId);
    const run: { progress: Progress; obstruction: ConeObstruction | null } = { progress, obstruction: null };
    const visit = async (entry: PatchEntry): Promise<boolean> => {
      const next = await this.#foldEntry(session, run.progress, entry);
      if (next instanceof ConeObstruction) {
        run.obstruction = next;
        return false;
      }
      run.progress = next;
      return true;
    };
    const range = { fromSha, toSha: writer.tipSha, visit };
    const diverged = await writer.feed.visitPatchesAfter(this.#scope.head.lane, writer.writerId, range);
    return diverged ?? run.obstruction ?? run.progress;
  }

  async #foldEntry(session: ConeFoldSession, progress: Progress, entry: PatchEntry): Promise<Progress | ConeObstruction> {
    const result = await ConeFold.fold(session, entry);
    if (result instanceof ConeObstruction) {
      return result;
    }
    const position = new ConeWriterPosition(entry.sha, entry.patch.lamport);
    progress.facts.push(new PatchWitnessFacts(entry));
    return {
      frontier: progress.frontier.advanced(entry.patch.writer, position),
      folded: progress.folded + 1,
      ownedReferences: session.admission.attachesOwnedReference(entry.patch) ? ConeOwnedReferenceMark.HELD : progress.ownedReferences,
      facts: progress.facts,
    };
  }

  #session(basis: ConeBasis, feed: ConePatchFeedPort): ConeFoldSession {
    return new ConeFoldSession({ store: this.#store, root: basis.root, from: basis.frontier,
      source: { feed, lane: this.#scope.head.lane }, admission: this.#admission, directory: this.#directory });
  }

  async #buildBasis(run: Readonly<{
    readonly start: ConeBasis;
    readonly session: ConeFoldSession;
    readonly progress: Progress;
    readonly feed: ConePatchFeedPort;
  }>): Promise<ConeBasis | ConeObstruction> {
    const root = await run.session.commit();
    const extended = await extendBasisWitness(run.start.witness, {
      entries: run.progress.facts,
      frontier: run.progress.frontier,
      root,
      store: this.#store,
      baseFrontier: run.start.frontier,
      legacyClockContext: {
        lane: this.#scope.head.lane, store: this.#store, meteredFeed: run.feed,
        chargeBaseHistoryWalk: noBaseHistoryWalkBudget,
      },
    });
    if (extended instanceof ConeObstruction) {
      return extended;
    }
    return new ConeBasis({ root, frontier: run.progress.frontier, ownedReferences: run.progress.ownedReferences, witness: extended.witness });
  }

  async #publish(run: {
    readonly start: ConeBasis;
    readonly session: ConeFoldSession;
    readonly stored: StoredConeBasis | null;
    readonly progress: Progress;
    readonly from: ConeBasis;
    readonly feed: ConePatchFeedPort;
  }): Promise<ConeIngestOutcome | null> {
    const basis = await this.#buildBasis(run);
    if (basis instanceof ConeObstruction) {
      return new ConeIngestObstructed(basis);
    }
    const published = await this.#store.publishBasis(this.#scope.head, basis, run.stored);
    return published === null ? null : new ConeIngestAdvanced(published, run.progress.folded, run.from);
  }
}

/** The progress of a run that starts from `basis`: its frontier and owned-reference mark, nothing folded yet. */
function startOf(basis: ConeBasis): Progress {
  return { frontier: basis.frontier, folded: 0, ownedReferences: basis.ownedReferences, facts: [] };
}

/** The last folded patch of a writer, or null when none is folded. */
function foldedSha(frontier: ConeFrontier, writerId: string): string | null {
  const position = frontier.position(writerId);
  return position === null ? null : position.sha;
}

/** Writers whose tip differs from the folded frontier, in writer-id order. */
function writersBehind(frontier: ConeFrontier, tips: ReadonlyMap<string, string>): Array<readonly [string, string]> {
  return [...tips]
    .filter(([writerId, tipSha]) => foldedSha(frontier, writerId) !== tipSha)
    .sort(([left], [right]) => compareStrings(left, right));
}

function resolveDirectoryLayout(layout: SelectionDirectoryLayout | undefined): SelectionDirectoryLayout {
  return layout ?? SelectionDirectoryLayout.CURRENT;
}

/** True when `frontier` folded a writer chain no longer present in `tips`. */
function hasRemovedWriter(frontier: ConeFrontier, tips: ReadonlyMap<string, string>): boolean {
  return frontier.entries().some(([writerId]) => !tips.has(writerId));
}
