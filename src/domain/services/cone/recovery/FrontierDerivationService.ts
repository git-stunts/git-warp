import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import SelectionDirectoryLayout from '../../../retained/SelectionDirectoryLayout.ts';
import { validateGraphName } from '../../../utils/RefLayout.ts';
import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import type ReferenceAdmissionPolicy from '../../ReferenceAdmissionPolicy.ts';
import ReferenceAdmissionStep from '../../ReferenceAdmissionStep.ts';
import requireAddDotOwnership from '../../requireAddDotOwnership.ts';
import ConeBasis from '../ConeBasis.ts';
import type ConeBasisWitness from '../ConeBasisWitness.ts';
import ConeFold from '../ConeFold.ts';
import ConeFoldSession from '../ConeFoldSession.ts';
import type ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import ConeOwnedReferenceMark from '../ConeOwnedReferenceMark.ts';
import ConeRecoveryObstruction from '../ConeRecoveryObstruction.ts';
import type ConeRoot from '../ConeRoot.ts';
import ConeWriterDivergedObstruction from '../ConeWriterDivergedObstruction.ts';
import ConeWriterPosition from '../ConeWriterPosition.ts';
import CausalClosureWitness from './CausalClosureWitness.ts';
import {
  extendCausalClosureWithLegacyBase,
  projectBasisWitness,
} from './ConeBasisWitnessExtension.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from './ConeDotPageUnavailableObstruction.ts';
import DotPageAwareRecordStore from './DotPageAwareRecordStore.ts';
import ExactDotMembershipWitness from './ExactDotMembershipWitness.ts';
import FrontierDerivationPlan, {
  type AnchorDerivationRef,
  type DerivationPlanContext,
  type ExtendCoverageRequest,
  type VerifyFrontierRequest,
} from './FrontierDerivationPlan.ts';
import HistoricalPatchUnavailableObstruction from './HistoricalPatchUnavailableObstruction.ts';
import VerifiedDerivationRecord from './VerifiedDerivationRecord.ts';
import WitnessedFrontierDerivation from './WitnessedFrontierDerivation.ts';

export type { AnchorDerivationRef, ExtendCoverageRequest, VerifyFrontierRequest };

export type FrontierDerivationServiceOptions = Readonly<{
  readonly lane: string;
  readonly store: ConeRecordStorePort;
  readonly feed: ConePatchFeedPort;
  readonly admission?: ReferenceAdmissionPolicy;
  readonly directory?: SelectionDirectoryLayout;
  readonly anchorDerivation?: AnchorDerivationRef;
}>;

type FoldProgress = Readonly<{
  readonly frontier: ConeFrontier;
  readonly ownedReferences: ConeOwnedReferenceMark;
  readonly validated: number;
  readonly entries: PatchEntry[];
}>;

type FoldedSession = Readonly<{
  readonly session: ConeFoldSession;
  readonly progress: FoldProgress;
}>;

/**
 * Replays pinned frontiers from genesis and incrementally extends witnessed
 * frontier-relative derivations across uncovered writer deltas within optional
 * cumulative recovery budgets (#1479, #1481, #1483).
 */
export default class FrontierDerivationService {
  readonly #lane: string;
  readonly #store: ConeRecordStorePort;
  readonly #feed: ConePatchFeedPort;
  readonly #admission: ReferenceAdmissionPolicy;
  readonly #directory: SelectionDirectoryLayout;
  readonly #anchorDerivation: AnchorDerivationRef | null;

  constructor(options: FrontierDerivationServiceOptions) {
    validateGraphName(options.lane);
    this.#lane = options.lane;
    this.#store = options.store;
    this.#feed = options.feed;
    this.#admission = ReferenceAdmissionStep.under(options.admission).policy;
    this.#directory = options.directory ?? SelectionDirectoryLayout.CURRENT;
    this.#anchorDerivation = options.anchorDerivation ?? null;
    Object.freeze(this);
  }

  /** Replays `[0..request.frontier]` from genesis without reading or mutating `cone/head`. */
  async verifyFrontier(request: VerifyFrontierRequest): Promise<VerifiedDerivationRecord | ConeObstruction> {
    const witnessed = await this.verifyWitnessedFrontier(request);
    return witnessed instanceof ConeObstruction ? witnessed : witnessed.derivation;
  }

  /** Replays `[0..request.frontier]` from genesis and attaches causal-closure and exact dot-membership witnesses (#1481). */
  async verifyWitnessedFrontier(request: VerifyFrontierRequest): Promise<WitnessedFrontierDerivation | ConeObstruction> {
    const plan = FrontierDerivationPlan.forVerify(this.#planContext(), request);
    return await this.#runWitnessed(plan, request.onBeforeFinalize);
  }

  /**
   * Advances `request.predecessor` from frontier `H` to `request.frontier` (`H'`)
   * by folding only uncovered or advanced writer deltas `H' \ H`, validating
   * every new patch through `requireAddDotOwnership` and extending both witnesses
   * incrementally without re-scanning `[0..H]` (#1483). `patchesValidated` on the
   * returned derivation records the number of delta patches validated in this step.
   */
  async extendCoverage(request: ExtendCoverageRequest): Promise<WitnessedFrontierDerivation | ConeObstruction> {
    const plan = FrontierDerivationPlan.forExtend(this.#planContext(), request);
    return await this.#runWitnessed(plan, request.onBeforeFinalize);
  }

  #planContext(): DerivationPlanContext {
    return {
      lane: this.#lane,
      store: this.#store,
      feed: this.#feed,
      anchorDerivation: this.#anchorDerivation,
    };
  }

  async #runWitnessed(
    plan: FrontierDerivationPlan,
    onBeforeFinalize: (() => Promise<void>) | undefined,
  ): Promise<WitnessedFrontierDerivation | ConeObstruction> {
    const folded = await this.#foldPlan(plan, onBeforeFinalize);
    if (folded instanceof ConeObstruction) {
      return folded;
    }
    const root = await folded.session.commit();
    const causalClosure = await this.#buildCausalClosure(plan, folded.progress, root);
    if (causalClosure instanceof ConeObstruction) {
      return causalClosure;
    }
    const dotMembership = await this.#buildDotMembership(plan.predecessor, folded.progress.entries, root);
    if (dotMembership instanceof ConeObstruction) {
      return dotMembership;
    }
    const witness = projectBasisWitness(causalClosure, dotMembership, folded.progress.frontier);
    const derivation = await this.#persistRecord({ plan, progress: folded.progress, root, witness });
    return new WitnessedFrontierDerivation({ derivation, causalClosure, dotMembership });
  }

  async #buildCausalClosure(
    plan: FrontierDerivationPlan,
    progress: FoldProgress,
    root: ConeRoot,
  ): Promise<CausalClosureWitness | ConeObstruction> {
    if (plan.predecessor === null) {
      return CausalClosureWitness.fromGenesis(progress.entries, progress.frontier);
    }
    const legacyClockContext = {
      lane: this.#lane,
      store: this.#store,
      meteredFeed: plan.feed,
      ...(plan.chargeBaseHistoryWalk === undefined ? {} : { chargeBaseHistoryWalk: plan.chargeBaseHistoryWalk }),
    };
    return await extendCausalClosureWithLegacyBase(plan.predecessor.causalClosure, {
      entries: progress.entries,
      frontier: progress.frontier,
      root,
      baseFrontier: plan.predecessor.derivation.frontier,
      legacyClockContext,
    });
  }

  async #foldPlan(
    plan: FrontierDerivationPlan,
    onBeforeFinalize: (() => Promise<void>) | undefined,
  ): Promise<FoldedSession | ConeObstruction> {
    const session = this.#openSession(plan);
    const progress = await this.#foldWriters(session, plan);
    if (progress instanceof ConeObstruction) {
      return progress;
    }
    requireExactFrontier(this.#lane, progress.frontier, plan.frontier);
    await onBeforeFinalize?.();
    return { session, progress };
  }

  #openSession(plan: FrontierDerivationPlan): ConeFoldSession {
    return new ConeFoldSession({
      store: new DotPageAwareRecordStore(this.#store),
      root: plan.baseBasis.root,
      from: plan.strandBase,
      source: { feed: plan.feed, lane: this.#lane },
      admission: this.#admission,
      directory: this.#directory,
    });
  }

  async #foldWriters(session: ConeFoldSession, plan: FrontierDerivationPlan): Promise<FoldProgress | ConeObstruction> {
    let progress = initialProgress(plan.baseBasis);
    for (const [writerId, tipSha] of plan.writersToFold()) {
      const next = await this.#foldWriter(session, progress, { writerId, tipSha, plan });
      if (next instanceof ConeObstruction) {
        return next;
      }
      progress = next;
    }
    return progress;
  }

  async #foldWriter(
    session: ConeFoldSession,
    progress: FoldProgress,
    writer: Readonly<{ readonly writerId: string; readonly tipSha: string; readonly plan: FrontierDerivationPlan }>,
  ): Promise<FoldProgress | ConeObstruction> {
    const fromSha = foldedSha(progress.frontier, writer.writerId);
    const range = await writer.plan.feed.patchesAfter(this.#lane, writer.writerId, { fromSha, toSha: writer.tipSha });
    if (range instanceof ConeWriterDivergedObstruction) {
      return range;
    }
    return await this.#foldEntries(session, progress, { entries: range.entries, baseRoot: writer.plan.baseBasis.root });
  }

  async #foldEntries(
    session: ConeFoldSession,
    progress: FoldProgress,
    batch: Readonly<{ readonly entries: readonly PatchEntry[]; readonly baseRoot: ConeRoot }>,
  ): Promise<FoldProgress | ConeObstruction> {
    let current = progress;
    for (const entry of batch.entries) {
      requireAddDotOwnership(entry.patch);
      const outcome = await this.#foldOneEntry(session, entry, batch.baseRoot);
      if (outcome instanceof ConeObstruction) {
        return outcome;
      }
      current.entries.push(entry);
      current = advanceProgress(session, current, entry);
    }
    return current;
  }

  async #foldOneEntry(session: ConeFoldSession, entry: PatchEntry, baseRoot: ConeRoot): Promise<ConeObstruction | null> {
    try {
      const outcome = await ConeFold.fold(session, entry);
      return outcome instanceof ConeObstruction ? classifyFoldObstruction(outcome) : null;
    } catch (error) {
      if (error instanceof ConeRecordError && error.code === E_CONE_DOT_PAGE_UNAVAILABLE) {
        return new ConeDotPageUnavailableObstruction({ root: baseRoot, detail: error.message });
      }
      throw error;
    }
  }

  async #buildDotMembership(
    predecessor: WitnessedFrontierDerivation | null,
    entries: readonly PatchEntry[],
    root: ConeRoot,
  ): Promise<ExactDotMembershipWitness | ConeDotPageUnavailableObstruction> {
    try {
      return predecessor === null
        ? await ExactDotMembershipWitness.fromGenesis(entries, this.#store, root)
        : await predecessor.dotMembership.extended(entries, this.#store, root);
    } catch (error) {
      if (error instanceof ConeRecordError && error.code === E_CONE_DOT_PAGE_UNAVAILABLE) {
        return new ConeDotPageUnavailableObstruction({ root, detail: error.message });
      }
      throw error;
    }
  }

  async #persistRecord(args: Readonly<{
    readonly plan: FrontierDerivationPlan;
    readonly progress: FoldProgress;
    readonly root: ConeRoot;
    readonly witness: ConeBasisWitness;
  }>): Promise<VerifiedDerivationRecord> {
    const basis = new ConeBasis({ root: args.root, frontier: args.progress.frontier, ownedReferences: args.progress.ownedReferences, witness: args.witness });
    const stored = await this.#store.storeBasis(basis);
    const { anchorTarget, admissionLaw, derivationLaw, predecessor } = args.plan;
    const derivationRef = anchorTarget === null ? null : await anchorTarget.anchor(anchorTarget.id, stored);
    return new VerifiedDerivationRecord({
      lane: this.#lane,
      derivationId: anchorTarget?.id ?? null,
      derivationRef,
      stored,
      admissionLaw,
      derivationLaw,
      predecessorRevision: predecessor === null ? null : predecessor.derivation.revision,
      patchesValidated: args.progress.validated,
    });
  }
}

function initialProgress(basis: ConeBasis): FoldProgress {
  return { frontier: basis.frontier, ownedReferences: basis.ownedReferences, validated: 0, entries: [] };
}

function advanceProgress(session: ConeFoldSession, progress: FoldProgress, entry: PatchEntry): FoldProgress {
  const position = new ConeWriterPosition(entry.sha, entry.patch.lamport);
  const ownedReferences = session.admission.attachesOwnedReference(entry.patch)
    ? ConeOwnedReferenceMark.HELD
    : progress.ownedReferences;
  return {
    frontier: progress.frontier.advanced(entry.patch.writer, position),
    ownedReferences,
    validated: progress.validated + 1,
    entries: progress.entries,
  };
}

function classifyFoldObstruction(outcome: ConeObstruction): ConeObstruction {
  if (outcome instanceof ConeRecoveryObstruction && outcome.reason !== 'inconsistent') {
    return new HistoricalPatchUnavailableObstruction(outcome);
  }
  return outcome;
}

function foldedSha(frontier: ConeFrontier, writerId: string): string | null {
  const position = frontier.position(writerId);
  return position === null ? null : position.sha;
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
