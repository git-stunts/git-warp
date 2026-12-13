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
import CausalClosureWitness from './CausalClosureWitness.ts';
import ExactDotMembershipWitness, { E_DERIVATION_DOT_UNWITNESSED } from './ExactDotMembershipWitness.ts';
import { MeteredConePatchFeed, type RecoveryBudgetOptions } from './RecoveryBudget.ts';
import VerifiedDerivationHologram, {
  LEGACY_UNVERIFIED_ADMISSION_LAW,
  type VerificationStatus,
} from './VerifiedDerivationHologram.ts';

export { LEGACY_UNVERIFIED_ADMISSION_LAW };

/** Default derivation law identifier for the layout-7 cone record trie. */
export const DEFAULT_DERIVATION_LAW = 'cone-record-trie/7';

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
  readonly verificationStatus?: VerificationStatus;
  readonly derivationRef?: string | null;
  readonly writerOrder?: readonly string[];
  readonly budget?: RecoveryBudgetOptions;
  readonly onBeforeFinalize?: () => Promise<void>;
}>;

/** Options for incrementally extending an existing verified hologram. */
export type ExtendCoverageOptions = Readonly<{
  readonly derivationRef?: string | null;
  readonly writerOrder?: readonly string[];
  readonly budget?: RecoveryBudgetOptions;
  readonly onBeforeFinalize?: () => Promise<void>;
}>;

type FoldProgress = Readonly<{
  readonly frontier: ConeFrontier;
  readonly ownedReferences: ConeOwnedReferenceMark;
  readonly validated: number;
  readonly entries: readonly PatchEntry[];
}>;

type FoldPlan = Readonly<{
  readonly basis: ConeBasis;
  readonly targetTips: ReadonlyMap<string, string>;
  readonly admissionLaw: string;
  readonly writerOrder: readonly string[] | undefined;
  readonly feed: ConePatchFeedPort;
}>;

type FinalizeRequest = Readonly<{
  readonly session: ConeFoldSession;
  readonly progress: FoldProgress;
  readonly admissionLaw: string;
  readonly derivationLaw: string;
  readonly verificationStatus: VerificationStatus;
  readonly causalClosure: CausalClosureWitness;
  readonly priorDotMembership: ExactDotMembershipWitness | null;
  readonly predecessorRevision: string | null;
  readonly derivationRef: string | null;
  readonly onBeforeFinalize: (() => Promise<void>) | undefined;
}>;

/**
 * Spike prototype for frontier-relative verified derivations: replays pinned
 * frontiers from scratch without mutating `cone/head`, pins concurrent
 * derivations under isolated refs, carries genesis-to-frontier causal closure
 * and exact per-OR-Set dot-membership witnesses across incremental extensions,
 * and supports deterministic budgets.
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
    const verificationStatus = options.verificationStatus ?? defaultVerificationStatus(admissionLaw);
    const { session, progress } = await this.#foldPlan({
      basis: ConeBasis.empty(),
      targetTips: options.frontier,
      admissionLaw,
      writerOrder: options.writerOrder,
      feed: this.#feedFor(options.budget),
    });
    requireExactFrontier(this.#lane, progress.frontier, options.frontier);
    const causalClosure = CausalClosureWitness.fromGenesis(progress.entries, progress.frontier);
    return await this.#finalize({
      session,
      progress,
      admissionLaw,
      derivationLaw,
      verificationStatus,
      causalClosure,
      priorDotMembership: null,
      predecessorRevision: null,
      derivationRef: options.derivationRef ?? null,
      onBeforeFinalize: options.onBeforeFinalize,
    });
  }

  /** Extends `hologram` across only uncovered or advanced writer ranges in `targetTips`. */
  async extendCoverage(
    hologram: VerifiedDerivationHologram,
    targetTips: ReadonlyMap<string, string>,
    options: ExtendCoverageOptions = {},
  ): Promise<VerifiedDerivationHologram> {
    this.#requireCompatibleHologram(hologram, targetTips);
    const { session, progress } = await this.#foldPlan({
      basis: hologram.basis,
      targetTips,
      admissionLaw: hologram.admissionLaw,
      writerOrder: options.writerOrder,
      feed: this.#feedFor(options.budget),
    });
    requireExactFrontier(this.#lane, progress.frontier, targetTips);
    const causalClosure = hologram.causalClosure.extended(progress.entries, progress.frontier);
    return await this.#finalize({
      session,
      progress,
      admissionLaw: hologram.admissionLaw,
      derivationLaw: hologram.derivationLaw,
      verificationStatus: hologram.verificationStatus,
      causalClosure,
      priorDotMembership: hologram.dotMembership,
      predecessorRevision: hologram.revision,
      derivationRef: options.derivationRef ?? null,
      onBeforeFinalize: options.onBeforeFinalize,
    });
  }

  #feedFor(budget: RecoveryBudgetOptions | undefined): ConePatchFeedPort {
    return budget === undefined ? this.#feed : new MeteredConePatchFeed(this.#feed, budget);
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
    requireWitnessedPredecessor(hologram);
    if (hasRemovedWriter(hologram.frontier, targetTips)) {
      throw new DerivedBasisRebuildRequiredError(hologram.derivationRef ?? hologram.revision);
    }
  }

  async #foldPlan(plan: FoldPlan): Promise<{ readonly session: ConeFoldSession; readonly progress: FoldProgress }> {
    const session = new ConeFoldSession({
      store: this.#store,
      root: plan.basis.root,
      from: plan.basis.frontier,
      source: { feed: plan.feed, lane: this.#lane },
      admission: this.#admission,
    });
    let progress = initialProgress(plan.basis);
    for (const [writerId, tipSha] of orderedBehind(plan.basis.frontier, plan.targetTips, plan.writerOrder)) {
      progress = await this.#foldWriter(session, progress, {
        writerId,
        tipSha,
        admissionLaw: plan.admissionLaw,
        feed: plan.feed,
      });
    }
    return { session, progress };
  }

  async #foldWriter(
    session: ConeFoldSession,
    progress: FoldProgress,
    writer: {
      readonly writerId: string;
      readonly tipSha: string;
      readonly admissionLaw: string;
      readonly feed: ConePatchFeedPort;
    },
  ): Promise<FoldProgress> {
    const fromSha = foldedSha(progress.frontier, writer.writerId);
    const range = await writer.feed.patchesAfter(this.#lane, writer.writerId, { fromSha, toSha: writer.tipSha });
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
    const root = await request.session.commit();
    const dotMembership = await this.#buildDotMembership(request.priorDotMembership, request.progress.entries, root);
    const basis = new ConeBasis(root, request.progress.frontier, request.progress.ownedReferences);
    const stored = await this.#store.storeBasis(basis);
    await this.#pinIfRequested(request.derivationRef, stored.revision);
    return new VerifiedDerivationHologram({
      lane: this.#lane,
      stored,
      admissionLaw: request.admissionLaw,
      derivationLaw: request.derivationLaw,
      verificationStatus: request.verificationStatus,
      causalClosure: request.causalClosure,
      dotMembership,
      predecessorRevision: request.predecessorRevision,
      derivationRef: request.derivationRef,
      patchesValidated: request.progress.validated,
    });
  }

  async #buildDotMembership(
    prior: ExactDotMembershipWitness | null,
    entries: readonly PatchEntry[],
    root: ConeBasis['root'],
  ): Promise<ExactDotMembershipWitness> {
    return prior === null
      ? await ExactDotMembershipWitness.fromGenesis(entries, this.#store, root)
      : await prior.extended(entries, this.#store, root);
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

function requireWitnessedPredecessor(hologram: VerifiedDerivationHologram): void {
  if (hologram.causalClosure.status === 'unwitnessed') {
    throw new ConeRecordError('Cannot extend an unwitnessed hologram without verifying from genesis', {
      code: 'E_DERIVATION_CAUSAL_UNWITNESSED',
    });
  }
  if (hologram.dotMembership.status === 'unwitnessed') {
    throw new ConeRecordError('Cannot extend a hologram without an exact dot-membership witness', {
      code: E_DERIVATION_DOT_UNWITNESSED,
    });
  }
}

function defaultVerificationStatus(admissionLaw: string): VerificationStatus {
  return admissionLaw === LEGACY_UNVERIFIED_ADMISSION_LAW ? 'unverified' : 'verified';
}

function initialProgress(basis: ConeBasis): FoldProgress {
  return { frontier: basis.frontier, ownedReferences: basis.ownedReferences, validated: 0, entries: [] };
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
    entries: [...progress.entries, entry],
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
