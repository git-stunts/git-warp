import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import ConeObstructedError from '../../../errors/ConeObstructedError.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../errors/DerivedBasisRebuildRequiredError.ts';
import { validateGraphName } from '../../../utils/RefLayout.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import ReferenceAdmissionPolicy from '../../ReferenceAdmissionPolicy.ts';
import requireAddDotOwnership from '../../requireAddDotOwnership.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../state/DerivedBasisAdmissionEpoch.ts';
import ConeBasis from '../ConeBasis.ts';
import ConeFold from '../ConeFold.ts';
import ConeFoldSession from '../ConeFoldSession.ts';
import type ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import ConeOwnedReferenceMark from '../ConeOwnedReferenceMark.ts';
import ConeWriterDivergedObstruction from '../ConeWriterDivergedObstruction.ts';
import ConeWriterPosition from '../ConeWriterPosition.ts';
import VerifiedDerivationHologram from './VerifiedDerivationHologram.ts';

/** Default derivation law identifier for the layout-7 cone record trie. */
export const DEFAULT_DERIVATION_LAW = 'cone-record-trie/7';

/** Legacy admission law label used to model an unverified pre-epoch derivation. */
export const LEGACY_UNVERIFIED_ADMISSION_LAW = 'legacy-unverified/0';

/** Callback that pins a stored basis tree OID under an isolated derivation ref. */
export type PinDerivationRef = (ref: string, revision: string) => Promise<void>;

/** Dependencies for frontier-relative derivation verification and incremental extension. */
export type FrontierRelativeRecoveryOptions = Readonly<{
  readonly lane: string;
  readonly store: ConeRecordStorePort;
  readonly feed: ConePatchFeedPort;
  readonly admission?: ReferenceAdmissionPolicy;
  readonly pinDerivation?: PinDerivationRef;
}>;

/** Options for verifying a pinned frontier from scratch. */
export type VerifyFrontierOptions = Readonly<{
  readonly frontier: ReadonlyMap<string, string>;
  readonly admissionLaw?: string;
  readonly derivationLaw?: string;
  readonly derivationRef?: string | null;
  readonly writerOrder?: readonly string[];
  readonly onBeforeFinalize?: () => Promise<void>;
}>;

/** Options for incrementally extending an existing verified hologram. */
export type ExtendCoverageOptions = Readonly<{
  readonly derivationRef?: string | null;
  readonly writerOrder?: readonly string[];
  readonly onBeforeFinalize?: () => Promise<void>;
}>;

type FoldProgress = Readonly<{
  readonly frontier: ConeFrontier;
  readonly ownedReferences: ConeOwnedReferenceMark;
  readonly validated: number;
}>;

type FoldPlan = Readonly<{
  readonly basis: ConeBasis;
  readonly targetTips: ReadonlyMap<string, string>;
  readonly admissionLaw: string;
  readonly writerOrder: readonly string[] | undefined;
}>;

type FinalizeRequest = Readonly<{
  readonly session: ConeFoldSession;
  readonly progress: FoldProgress;
  readonly admissionLaw: string;
  readonly derivationLaw: string;
  readonly predecessorRevision: string | null;
  readonly derivationRef: string | null;
  readonly onBeforeFinalize: (() => Promise<void>) | undefined;
}>;

/**
 * Spike prototype for frontier-relative verified derivations: replays pinned
 * frontiers from scratch without mutating `cone/head`, pins concurrent
 * derivations under isolated refs, and incrementally extends coverage over
 * newly discovered writer deltas.
 */
export default class FrontierRelativeRecoverySpike {
  readonly #lane: string;
  readonly #store: ConeRecordStorePort;
  readonly #feed: ConePatchFeedPort;
  readonly #admission: ReferenceAdmissionPolicy;
  readonly #pinDerivation: PinDerivationRef | null;

  /** Creates a frontier-relative recovery runner bound to one lane and its ports. */
  constructor(options: FrontierRelativeRecoveryOptions) {
    validateGraphName(options.lane);
    this.#lane = options.lane;
    this.#store = options.store;
    this.#feed = options.feed;
    this.#admission = options.admission ?? ReferenceAdmissionPolicy.CURRENT;
    this.#pinDerivation = options.pinDerivation ?? null;
    Object.freeze(this);
  }

  /** Replays `options.frontier` from scratch under the requested admission law. */
  async verifyFrontier(options: VerifyFrontierOptions): Promise<VerifiedDerivationHologram> {
    const admissionLaw = options.admissionLaw ?? DERIVED_BASIS_ADMISSION_EPOCH;
    const derivationLaw = options.derivationLaw ?? DEFAULT_DERIVATION_LAW;
    const basis = ConeBasis.empty();
    const { session, progress } = await this.#foldPlan({
      basis,
      targetTips: options.frontier,
      admissionLaw,
      writerOrder: options.writerOrder,
    });
    requireExactFrontier(this.#lane, progress.frontier, options.frontier);
    return await this.#finalize({
      session,
      progress,
      admissionLaw,
      derivationLaw,
      predecessorRevision: null,
      derivationRef: options.derivationRef ?? null,
      onBeforeFinalize: options.onBeforeFinalize,
    });
  }

  /** Extends `hologram` across only uncovered or advanced writer ranges in `targetTips`. */
  async extendCoverage(
    hologram: VerifiedDerivationHologram,
    targetTips: ReadonlyMap<string, string>,
    options?: ExtendCoverageOptions,
  ): Promise<VerifiedDerivationHologram> {
    this.#requireCompatibleHologram(hologram, targetTips);
    const { session, progress } = await this.#foldPlan({
      basis: hologram.basis,
      targetTips,
      admissionLaw: hologram.admissionLaw,
      writerOrder: options?.writerOrder,
    });
    requireExactFrontier(this.#lane, progress.frontier, targetTips);
    return await this.#finalize({
      session,
      progress,
      admissionLaw: hologram.admissionLaw,
      derivationLaw: hologram.derivationLaw,
      predecessorRevision: hologram.revision,
      derivationRef: options?.derivationRef ?? null,
      onBeforeFinalize: options?.onBeforeFinalize,
    });
  }

  #requireCompatibleHologram(
    hologram: VerifiedDerivationHologram,
    targetTips: ReadonlyMap<string, string>,
  ): void {
    if (hologram.lane !== this.#lane) {
      throw new ConeRecordError('Hologram belongs to a different lane', {
        context: { expectedLane: this.#lane, actualLane: hologram.lane },
      });
    }
    if (hasRemovedWriter(hologram.frontier, targetTips)) {
      throw new DerivedBasisRebuildRequiredError(hologram.derivationRef ?? hologram.revision);
    }
  }

  async #foldPlan(plan: FoldPlan): Promise<{ readonly session: ConeFoldSession; readonly progress: FoldProgress }> {
    const session = new ConeFoldSession({
      store: this.#store,
      root: plan.basis.root,
      from: plan.basis.frontier,
      source: { feed: this.#feed, lane: this.#lane },
      admission: this.#admission,
    });
    let progress = initialProgress(plan.basis);
    for (const [writerId, tipSha] of orderedBehind(plan.basis.frontier, plan.targetTips, plan.writerOrder)) {
      progress = await this.#foldWriter(session, progress, { writerId, tipSha, admissionLaw: plan.admissionLaw });
    }
    return { session, progress };
  }

  async #foldWriter(
    session: ConeFoldSession,
    progress: FoldProgress,
    writer: { readonly writerId: string; readonly tipSha: string; readonly admissionLaw: string },
  ): Promise<FoldProgress> {
    const fromSha = foldedSha(progress.frontier, writer.writerId);
    const range = await this.#feed.patchesAfter(this.#lane, writer.writerId, { fromSha, toSha: writer.tipSha });
    if (range instanceof ConeWriterDivergedObstruction) {
      throw new ConeObstructedError(this.#lane, range);
    }
    let current = progress;
    for (const entry of range.entries) {
      current = await this.#foldEntry(session, current, { entry, admissionLaw: writer.admissionLaw });
    }
    return current;
  }

  async #foldEntry(
    session: ConeFoldSession,
    progress: FoldProgress,
    item: { readonly entry: PatchEntry; readonly admissionLaw: string },
  ): Promise<FoldProgress> {
    enforceAdmissionLaw(item.admissionLaw, item.entry);
    const outcome = await ConeFold.fold(session, item.entry);
    if (outcome instanceof ConeObstruction) {
      throw new ConeObstructedError(this.#lane, outcome);
    }
    return advanceProgress(session, progress, item.entry);
  }

  async #finalize(request: FinalizeRequest): Promise<VerifiedDerivationHologram> {
    if (request.onBeforeFinalize !== undefined) {
      await request.onBeforeFinalize();
    }
    const basis = new ConeBasis(
      await request.session.commit(),
      request.progress.frontier,
      request.progress.ownedReferences,
    );
    const stored = await this.#store.storeBasis(basis);
    await this.#pinIfRequested(request.derivationRef, stored.revision);
    return new VerifiedDerivationHologram({
      lane: this.#lane,
      stored,
      admissionLaw: request.admissionLaw,
      derivationLaw: request.derivationLaw,
      predecessorRevision: request.predecessorRevision,
      derivationRef: request.derivationRef,
      patchesValidated: request.progress.validated,
    });
  }

  async #pinIfRequested(ref: string | null, revision: string): Promise<void> {
    if (ref === null) {
      return;
    }
    if (this.#pinDerivation === null) {
      throw new ConeRecordError('Pinning a derivation ref requires a pinDerivation boundary', {
        context: { ref },
      });
    }
    await this.#pinDerivation(ref, revision);
  }
}

function initialProgress(basis: ConeBasis): FoldProgress {
  return { frontier: basis.frontier, ownedReferences: basis.ownedReferences, validated: 0 };
}

function advanceProgress(session: ConeFoldSession, progress: FoldProgress, entry: PatchEntry): FoldProgress {
  const position = new ConeWriterPosition(entry.sha, entry.patch.lamport);
  const owned = session.admission.attachesOwnedReference(entry.patch)
    ? ConeOwnedReferenceMark.HELD
    : progress.ownedReferences;
  return {
    frontier: progress.frontier.advanced(entry.patch.writer, position),
    ownedReferences: owned,
    validated: progress.validated + 1,
  };
}

function enforceAdmissionLaw(admissionLaw: string, entry: PatchEntry): void {
  if (admissionLaw === DERIVED_BASIS_ADMISSION_EPOCH) {
    requireAddDotOwnership(entry.patch);
  }
}

function foldedSha(frontier: ConeFrontier, writerId: string): string | null {
  const position = frontier.position(writerId);
  return position === null ? null : position.sha;
}

function hasRemovedWriter(frontier: ConeFrontier, targetTips: ReadonlyMap<string, string>): boolean {
  return frontier.entries().some(([writerId]) => !targetTips.has(writerId));
}

function orderedBehind(
  frontier: ConeFrontier,
  targetTips: ReadonlyMap<string, string>,
  writerOrder: readonly string[] | undefined,
): Array<readonly [string, string]> {
  const behind = [...targetTips].filter(([writerId, tipSha]) => foldedSha(frontier, writerId) !== tipSha);
  if (writerOrder === undefined) {
    return behind.sort(([left], [right]) => compareStrings(left, right));
  }
  const rank = new Map(writerOrder.map((writerId, index) => [writerId, index]));
  return behind.sort(([left], [right]) => compareByRank(rank, left, right));
}

function compareByRank(rank: ReadonlyMap<string, number>, left: string, right: string): number {
  const leftRank = rank.get(left);
  const rightRank = rank.get(right);
  if (leftRank !== undefined && rightRank !== undefined && leftRank !== rightRank) {
    return leftRank - rightRank;
  }
  return compareStrings(left, right);
}

function requireExactFrontier(
  lane: string,
  actual: ConeFrontier,
  requested: ReadonlyMap<string, string>,
): void {
  const entries = actual.entries();
  const mismatch = entries.length !== requested.size
    || entries.some(([writer, position]) => requested.get(writer) !== position.sha);
  if (mismatch) {
    throw new ConeRecordError('Derivation did not replay the exact requested frontier', {
      code: 'E_CONE_REBUILD_FRONTIER',
      context: { lane },
    });
  }
}
