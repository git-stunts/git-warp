import type PatchEntry from '../../artifacts/PatchEntry.ts';
import DerivedBasisRebuildRequiredError from '../../errors/DerivedBasisRebuildRequiredError.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type ConePatchFeedPort from '../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../ports/ConeRecordStorePort.ts';
import type CapturedConeBasis from './CapturedConeBasis.ts';
import ConeBasis from './ConeBasis.ts';
import ConeCapturedBasisObstruction from './ConeCapturedBasisObstruction.ts';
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
import ConeWriterDivergedObstruction from './ConeWriterDivergedObstruction.ts';
import ConeWriterPosition from './ConeWriterPosition.ts';
import LaneConeScope from './LaneConeScope.ts';
import type StoredConeBasis from './StoredConeBasis.ts';
import ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';

/** Publication attempts before an advance reports contention. */
export const CONE_INGEST_ATTEMPTS = 4;

type ConeAdvanceMode = 'authority' | 'bounded-read';

type WriterFold = Readonly<{
  readonly behind: ReadonlyArray<readonly [string, string]>;
  readonly validateEntry?: (entry: PatchEntry) => void;
}>;

type Progress = { readonly frontier: ConeFrontier; readonly folded: number; readonly ownedReferences: ConeOwnedReferenceMark };

/**
 * Advances one cone basis to its writers' tips (#1039). The scope names the
 * basis: the lane's own, a strand's pinned base, or a strand's base plus its
 * own patches; it supplies the tips and the basis to start from.
 *
 * For each writer whose tip differs from the folded frontier, the feed lists
 * the new range once and decodes each patch once; patches fold in writer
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

  constructor(options: {
    readonly store: ConeRecordStorePort;
    readonly feed: ConePatchFeedPort;
    readonly scope: ConeBasisScope;
    readonly attempts?: number;
    /** Owned-reference admission each fold runs (#819, F-8); the production policy when absent. */
    readonly admission?: ReferenceAdmissionPolicy;
  }) {
    this.#store = options.store;
    this.#feed = options.feed;
    this.#scope = options.scope;
    this.#attempts = options.attempts ?? CONE_INGEST_ATTEMPTS;
    this.#admission = options.admission ?? ReferenceAdmissionPolicy.CURRENT;
    if (!Number.isSafeInteger(this.#attempts) || this.#attempts < 1) {
      throw new ConeRecordError('Cone ingest needs at least one attempt');
    }
    Object.freeze(this);
  }

  /** Folds every patch new since the published frontier. */
  async advance(): Promise<ConeIngestOutcome> {
    return await this.#advance('authority');
  }

  /** Advances from a verified basis without replaying any previously unfolded writer prefix. */
  async advanceForRead(): Promise<ConeIngestOutcome> {
    return await this.#advance('bounded-read');
  }

  async #advance(mode: ConeAdvanceMode): Promise<ConeIngestOutcome> {
    for (let attempt = 0; attempt < this.#attempts; attempt += 1) {
      const outcome = await this.#attemptAdvance(mode);
      if (outcome !== null) {
        return outcome;
      }
    }
    return new ConeIngestObstructed(new ConeContendedObstruction(this.#scope.head.lane, this.#attempts));
  }

  /** Replays a fixed frontier from authoritative patches without opening or publishing a saved basis. */
  async rebuildFromAuthority(tips: ReadonlyMap<string, string>): Promise<ConeBasis | ConeObstruction> {
    return await this.#replay(ConeBasis.empty(), new Map(tips));
  }

  /** Rebuilds the pinned lane prefix first, then folds all strand and braid chains on it. */
  async rebuildStrandFromAuthority(
    { baseTips, overlayTips, lamportCeiling }: {
      readonly baseTips: ReadonlyMap<string, string>;
      readonly overlayTips: ReadonlyMap<string, string>;
      readonly lamportCeiling: number | null;
    },
  ): Promise<Readonly<{ base: ConeBasis; head: ConeBasis }> | ConeObstruction> {
    const validateEntry = lamportCeiling === null ? undefined : requireCapturedCeiling(lamportCeiling);
    const base = await this.#replay(ConeBasis.empty(), new Map(baseTips), validateEntry);
    if (base instanceof ConeObstruction) {
      return base;
    }
    const head = await this.#replay(base, new Map([...baseTips, ...overlayTips]));
    return head instanceof ConeObstruction ? head : { base, head };
  }

  async #replay(
    basis: ConeBasis, requested: ReadonlyMap<string, string>, validateEntry?: (entry: PatchEntry) => void,
  ): Promise<ConeBasis | ConeObstruction> {
    const session = this.#session(basis);
    const progress = await this.#foldWriters(session, basis, {
      behind: writersBehind(basis.frontier, requested),
      ...(validateEntry === undefined ? {} : { validateEntry }),
    });
    if (progress instanceof ConeObstruction) {
      return progress;
    }
    const actual = progress.frontier.entries();
    if (actual.length !== requested.size || actual.some(([writer, position]) => requested.get(writer) !== position.sha)) {
      throw new ConeRecordError('Rebuild did not replay the exact authoritative frontier', {
        code: 'E_CONE_REBUILD_FRONTIER',
        context: { lane: this.#scope.head.lane },
      });
    }
    return new ConeBasis(await session.commit(), progress.frontier, progress.ownedReferences);
  }

  /** Folds exactly the authorized tips and leaves any competing live publication in place. */
  async advanceCaptured(capture: CapturedConeBasis): Promise<ConeBasis | ConeObstruction> {
    const stored = capture.seedRevision === null ? null : await this.#store.readBasisAt(this.#scope.head, capture.seedRevision);
    const start = this.#capturedStart(stored, capture.writerTips());
    if (start instanceof ConeObstruction) {
      return start;
    }
    if (!start.staleWriter && capture.matches(start.basis.frontier)) {
      return start.basis;
    }
    return await this.#foldCaptured(capture, start.basis, stored);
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

  async #foldCaptured(capture: CapturedConeBasis, basis: ConeBasis, stored: StoredConeBasis | null): Promise<ConeBasis | ConeObstruction> {
    const session = this.#session(basis);
    const behind = writersBehind(basis.frontier, capture.writerTips());
    this.#requireFoldedWriters(basis, behind);
    const progress = await this.#foldWriters(session, basis, { behind });
    if (progress instanceof ConeObstruction) {
      return progress;
    }
    if (!capture.matches(progress.frontier)) {
      return new ConeCapturedBasisObstruction();
    }
    const captured = new ConeBasis(await session.commit(), progress.frontier, progress.ownedReferences);
    await this.#store.publishBasis(this.#scope.head, captured, stored);
    return captured;
  }

  /**
   * Folds one patch this clone just committed on top of `parentSha`. When the
   * basis has not folded that parent, or another fold wins the head, this
   * falls back to a full advance, which also folds the patch.
   */
  async foldCommitted(entry: PatchEntry, parentSha: string | null): Promise<ConeIngestOutcome> {
    const read = await this.#readBasis('authority');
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
    const session = this.#session(basis);
    const result = await this.#foldEntries(session, startOf(basis), [entry]);
    if (result instanceof ConeObstruction) {
      return new ConeIngestObstructed(result);
    }
    const published = await this.#publish({ session, stored, progress: result, from: basis });
    return published ?? await this.advance();
  }

  /**
   * The published basis, or the scope's seed while nothing is published under
   * its head. A basis marked as holding owned facts is refused here while
   * admission is closed (#1310), before any record is read, so no advance,
   * read or write goes on over it.
   */
  async #readBasis(mode: ConeAdvanceMode): Promise<{ readonly stored: StoredConeBasis | null; readonly basis: ConeBasis } | ConeObstruction> {
    const stored = await this.#store.readBasis(this.#scope.head);
    if (stored !== null) {
      return this.#markObstruction(stored.basis) ?? { stored, basis: stored.basis };
    }
    const seed = mode === 'bounded-read' ? this.#boundedEmptySeed() : await this.#scope.seed();
    return seed instanceof ConeObstruction ? seed : { stored: null, basis: seed };
  }

  #boundedEmptySeed(): ConeBasis {
    if (!(this.#scope instanceof LaneConeScope)) {
      throw new DerivedBasisRebuildRequiredError(this.#scope.head.ref());
    }
    return ConeBasis.empty();
  }

  #markObstruction(basis: ConeBasis): ConeOwnedReferenceObstruction | null {
    if (!basis.ownedReferences.holdsOwnedFacts) {
      return null;
    }
    const refusal = this.#admission.markObstruction(`cone basis ${this.#scope.head.ref()}`);
    return refusal === null ? null : new ConeOwnedReferenceObstruction(refusal);
  }

  async #attemptAdvance(mode: ConeAdvanceMode): Promise<ConeIngestOutcome | null> {
    const read = await this.#readBasis(mode);
    if (read instanceof ConeObstruction) {
      return new ConeIngestObstructed(read);
    }
    const tips = await this.#scope.tips(this.#feed);
    const start = await this.#advanceStart(read, tips, mode);
    if (start instanceof ConeObstruction) {
      return new ConeIngestObstructed(start);
    }
    const behind = writersBehind(start.basis.frontier, tips);
    this.#requireBoundedWriters(mode, start.basis, behind);
    if (behind.length === 0 && !start.staleWriter) {
      return new ConeIngestCurrent(read.stored, start.basis);
    }
    return await this.#foldAndPublish({ start: start.basis, stored: read.stored, from: read.basis, behind });
  }

  async #advanceStart(
    read: { readonly stored: StoredConeBasis | null; readonly basis: ConeBasis },
    tips: ReadonlyMap<string, string>,
    mode: ConeAdvanceMode,
  ): Promise<{ readonly basis: ConeBasis; readonly staleWriter: boolean } | ConeObstruction> {
    if (read.stored === null || !hasRemovedWriter(read.basis.frontier, tips)) {
      return { basis: read.basis, staleWriter: false };
    }
    if (mode === 'bounded-read') {
      throw new DerivedBasisRebuildRequiredError(this.#scope.head.ref());
    }
    const seed = await this.#scope.seed();
    return seed instanceof ConeObstruction ? seed : { basis: seed, staleWriter: true };
  }

  async #foldAndPublish(run: {
    readonly start: ConeBasis;
    readonly stored: StoredConeBasis | null;
    readonly from: ConeBasis;
    readonly behind: ReadonlyArray<readonly [string, string]>;
  }): Promise<ConeIngestOutcome | null> {
    const session = this.#session(run.start);
    const progress = await this.#foldWriters(session, run.start, { behind: run.behind });
    if (progress instanceof ConeObstruction) {
      return new ConeIngestObstructed(progress);
    }
    return await this.#publish({ session, stored: run.stored, progress, from: run.from });
  }

  #requireBoundedWriters(mode: ConeAdvanceMode, basis: ConeBasis, behind: WriterFold['behind']): void {
    if (mode === 'bounded-read') { this.#requireFoldedWriters(basis, behind); }
  }

  #requireFoldedWriters(basis: ConeBasis, behind: WriterFold['behind']): void {
    if (behind.some(([writer]) => basis.frontier.position(writer) === null)) {
      throw new DerivedBasisRebuildRequiredError(this.#scope.head.ref());
    }
  }

  async #foldWriters(session: ConeFoldSession, basis: ConeBasis, { behind, validateEntry }: WriterFold): Promise<Progress | ConeObstruction> {
    let progress = startOf(basis);
    for (const [writerId, tipSha] of behind) {
      const next = await this.#foldWriter(session, progress, { writerId, tipSha, validateEntry });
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
    writer: { readonly writerId: string; readonly tipSha: string; readonly validateEntry: ((entry: PatchEntry) => void) | undefined },
  ): Promise<Progress | ConeObstruction> {
    const fromSha = foldedSha(progress.frontier, writer.writerId);
    const range = await this.#feed.patchesAfter(this.#scope.head.lane, writer.writerId, { fromSha, toSha: writer.tipSha });
    if (range instanceof ConeWriterDivergedObstruction) {
      return range;
    }
    if (writer.validateEntry !== undefined) { range.entries.forEach(writer.validateEntry); }
    return await this.#foldEntries(session, progress, range.entries);
  }

  async #foldEntries(
    session: ConeFoldSession,
    start: Progress,
    entries: readonly PatchEntry[],
  ): Promise<Progress | ConeObstruction> {
    let progress = start;
    for (const entry of entries) {
      const result = await ConeFold.fold(session, entry);
      if (result instanceof ConeObstruction) {
        return result;
      }
      const position = new ConeWriterPosition(entry.sha, entry.patch.lamport);
      progress = {
        frontier: progress.frontier.advanced(entry.patch.writer, position),
        folded: progress.folded + 1,
        ownedReferences: session.admission.attachesOwnedReference(entry.patch) ? ConeOwnedReferenceMark.HELD : progress.ownedReferences,
      };
    }
    return progress;
  }

  #session(basis: ConeBasis): ConeFoldSession {
    return new ConeFoldSession({ store: this.#store, root: basis.root, from: basis.frontier,
      source: { feed: this.#feed, lane: this.#scope.head.lane }, admission: this.#admission });
  }

  async #publish(run: {
    readonly session: ConeFoldSession;
    readonly stored: StoredConeBasis | null;
    readonly progress: Progress;
    readonly from: ConeBasis;
  }): Promise<ConeIngestAdvanced | null> {
    const basis = new ConeBasis(await run.session.commit(), run.progress.frontier, run.progress.ownedReferences);
    const published = await this.#store.publishBasis(this.#scope.head, basis, run.stored);
    return published === null ? null : new ConeIngestAdvanced(published, run.progress.folded, run.from);
  }
}

/** The progress of a run that starts from `basis`: its frontier and owned-reference mark, nothing folded yet. */
function startOf(basis: ConeBasis): Progress {
  return { frontier: basis.frontier, folded: 0, ownedReferences: basis.ownedReferences };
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
function requireCapturedCeiling(ceiling: number): (entry: PatchEntry) => void {
  return (entry) => {
    if (entry.patch.lamport > ceiling) {
      throw new ConeRecordError('Pinned frontier exceeds its captured Lamport ceiling', {
        code: 'E_CONE_REBUILD_FRONTIER', context: { sha: entry.sha, ceiling },
      });
    }
  };
}

/** True when `frontier` folded a writer chain no longer present in `tips`. */
function hasRemovedWriter(frontier: ConeFrontier, tips: ReadonlyMap<string, string>): boolean {
  return frontier.entries().some(([writerId]) => !tips.has(writerId));
}
