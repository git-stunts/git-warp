import MintId from '../../../crdt/MintId.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../errors/DerivedBasisRebuildRequiredError.ts';
import { validateDerivationId } from '../../../utils/ConeRefLayout.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../state/DerivedBasisAdmissionEpoch.ts';
import ConeBasis from '../ConeBasis.ts';
import ConeFrontier from '../ConeFrontier.ts';
import type StoredConeBasis from '../StoredConeBasis.ts';
import { E_DERIVATION_CAUSAL_UNWITNESSED } from './CausalClosureWitness.ts';
import { E_DERIVATION_DOT_UNWITNESSED } from './ExactDotMembershipWitness.ts';
import { requireLawIdentity } from './HistoricalVerificationStatus.ts';
import MeteredConePatchFeed from './MeteredConePatchFeed.ts';
import type { RecoveryBudgetOptions } from './RecoveryBudgetTracker.ts';
import WitnessedFrontierDerivation from './WitnessedFrontierDerivation.ts';

/** Callback that anchors a stored basis under `refs/warp/<lane>/cone/derivations/<id>`. */
export type AnchorDerivationRef = (derivationId: string, stored: StoredConeBasis) => Promise<string>;

/** Resolved derivation anchor binding validated before any storage I/O. */
export type AnchorTarget = Readonly<{
  readonly id: string;
  readonly anchor: AnchorDerivationRef;
}>;

/** Request for replaying a pinned frontier from genesis (#1479, #1483). */
export type VerifyFrontierRequest = Readonly<{
  readonly frontier: ReadonlyMap<string, string>;
  readonly derivationId?: string;
  readonly admissionLaw?: string;
  readonly derivationLaw?: string;
  readonly strandBase?: ConeFrontier;
  readonly writerOrder?: readonly string[];
  readonly budget?: RecoveryBudgetOptions;
  readonly onBeforeFinalize?: () => Promise<void>;
}>;

/** Request for incrementally extending an existing witnessed derivation across uncovered deltas (#1483). */
export type ExtendCoverageRequest = Readonly<{
  readonly predecessor: WitnessedFrontierDerivation;
  readonly frontier: ReadonlyMap<string, string>;
  readonly derivationId?: string;
  readonly strandBase?: ConeFrontier;
  readonly writerOrder?: readonly string[];
  readonly budget?: RecoveryBudgetOptions;
  readonly chargeBaseHistoryWalk?: (count: number) => void;
  readonly onBeforeFinalize?: () => Promise<void>;
}>;

/** Service-side immutable boundaries required to validate and build a derivation plan. */
export type DerivationPlanContext = Readonly<{
  readonly lane: string;
  readonly store: ConeRecordStorePort;
  readonly feed: ConePatchFeedPort;
  readonly anchorDerivation: AnchorDerivationRef | null;
}>;

type PlanFields = Readonly<{
  readonly baseBasis: ConeBasis;
  readonly frontier: ReadonlyMap<string, string>;
  readonly anchorTarget: AnchorTarget | null;
  readonly admissionLaw: string;
  readonly derivationLaw: string;
  readonly strandBase: ConeFrontier;
  readonly writerOrder: readonly string[] | undefined;
  readonly feed: ConePatchFeedPort;
  readonly predecessor: WitnessedFrontierDerivation | null;
  readonly chargeBaseHistoryWalk: ((count: number) => void) | undefined;
}>;

/** Pre-validated, synchronously snapshotted execution plan for frontier derivation or extension (#1483). */
export default class FrontierDerivationPlan {
  readonly baseBasis: ConeBasis;
  readonly frontier: ReadonlyMap<string, string>;
  readonly anchorTarget: AnchorTarget | null;
  readonly admissionLaw: string;
  readonly derivationLaw: string;
  readonly strandBase: ConeFrontier;
  readonly writerOrder: readonly string[] | undefined;
  readonly feed: ConePatchFeedPort;
  readonly predecessor: WitnessedFrontierDerivation | null;
  readonly chargeBaseHistoryWalk: ((count: number) => void) | undefined;

  private constructor(fields: PlanFields) {
    this.baseBasis = fields.baseBasis;
    this.frontier = fields.frontier;
    this.anchorTarget = fields.anchorTarget;
    this.admissionLaw = fields.admissionLaw;
    this.derivationLaw = fields.derivationLaw;
    this.strandBase = fields.strandBase;
    this.writerOrder = fields.writerOrder;
    this.feed = fields.feed;
    this.predecessor = fields.predecessor;
    this.chargeBaseHistoryWalk = fields.chargeBaseHistoryWalk;
    Object.freeze(this);
  }

  /** Validates and snapshots a genesis-to-frontier derivation plan before any I/O. */
  static forVerify(ctx: DerivationPlanContext, request: VerifyFrontierRequest): FrontierDerivationPlan {
    const admissionLaw = requireSupportedAdmissionLaw(ctx.lane, request.admissionLaw);
    const derivationLaw = requireLawIdentity(request.derivationLaw ?? ctx.store.recordLayout().trim(), 'derivationLaw');
    const frontier = new Map(request.frontier);
    const baseBasis = ConeBasis.empty();
    const strandBase = resolveStrandBase(ctx.lane, {
      writerIds: [...frontier.keys()],
      strandBase: request.strandBase,
      fallback: baseBasis.frontier,
    });
    return new FrontierDerivationPlan({
      baseBasis,
      frontier,
      anchorTarget: resolveAnchorTarget(ctx, request.derivationId),
      admissionLaw,
      derivationLaw,
      strandBase,
      writerOrder: snapshotWriterOrder(request.writerOrder),
      feed: feedForBudget(ctx.feed, request.budget),
      predecessor: null,
      chargeBaseHistoryWalk: undefined,
    });
  }

  /** Validates and snapshots an incremental coverage-extension plan before any I/O. */
  static forExtend(ctx: DerivationPlanContext, request: ExtendCoverageRequest): FrontierDerivationPlan {
    const predecessor = requireExtendablePredecessor(ctx.lane, request.predecessor);
    const frontier = new Map(request.frontier);
    const writerOrder = snapshotWriterOrder(request.writerOrder);
    requireNoRemovedWriter(predecessor, frontier);
    const baseBasis = predecessor.derivation.basis;
    const behindWriters = orderedBehind(baseBasis.frontier, frontier, writerOrder).map(([writer]) => writer);
    const strandBase = resolveStrandBase(ctx.lane, {
      writerIds: behindWriters,
      strandBase: request.strandBase,
      fallback: baseBasis.frontier,
    });
    return new FrontierDerivationPlan({
      baseBasis,
      frontier,
      anchorTarget: resolveAnchorTarget(ctx, request.derivationId),
      admissionLaw: predecessor.derivation.admissionLaw,
      derivationLaw: predecessor.derivation.derivationLaw,
      strandBase,
      writerOrder,
      feed: feedForBudget(ctx.feed, request.budget),
      predecessor,
      chargeBaseHistoryWalk: request.chargeBaseHistoryWalk,
    });
  }

  /** Returns only writers uncovered or advanced beyond `baseBasis.frontier`, in deterministic fold order. */
  writersToFold(): Array<readonly [string, string]> {
    return orderedBehind(this.baseBasis.frontier, this.frontier, this.writerOrder);
  }
}

function requireSupportedAdmissionLaw(lane: string, explicit: string | undefined): string {
  const admissionLaw = explicit ?? DERIVED_BASIS_ADMISSION_EPOCH;
  if (admissionLaw !== DERIVED_BASIS_ADMISSION_EPOCH) {
    throw new ConeRecordError(`Unsupported admission law for frontier derivation: ${admissionLaw}`, {
      code: 'E_UNSUPPORTED_ADMISSION_LAW',
      context: { lane, admissionLaw, required: DERIVED_BASIS_ADMISSION_EPOCH },
    });
  }
  return admissionLaw;
}

function requireExtendablePredecessor(
  lane: string,
  predecessor: WitnessedFrontierDerivation,
): WitnessedFrontierDerivation {
  if (!(predecessor instanceof WitnessedFrontierDerivation)) {
    throw new ConeRecordError('Incremental coverage extension requires a WitnessedFrontierDerivation predecessor', {
      code: 'E_CONE_RECORD_CORRUPT',
    });
  }
  if (predecessor.derivation.lane !== lane) {
    throw new ConeRecordError('Predecessor derivation belongs to a different lane', {
      code: 'E_CONE_RECORD_CORRUPT',
      context: { expectedLane: lane, actualLane: predecessor.derivation.lane },
    });
  }
  requireSupportedAdmissionLaw(lane, predecessor.derivation.admissionLaw);
  requireWitnessedPredecessor(predecessor);
  return predecessor;
}

function requireWitnessedPredecessor(predecessor: WitnessedFrontierDerivation): void {
  if (predecessor.causalClosure.status === 'unwitnessed') {
    throw new ConeRecordError('Cannot extend an unwitnessed derivation without verifying from genesis', {
      code: E_DERIVATION_CAUSAL_UNWITNESSED,
    });
  }
  if (predecessor.dotMembership.status === 'unwitnessed') {
    throw new ConeRecordError('Cannot extend a derivation without an exact dot-membership witness', {
      code: E_DERIVATION_DOT_UNWITNESSED,
    });
  }
}

function requireNoRemovedWriter(
  predecessor: WitnessedFrontierDerivation,
  targetTips: ReadonlyMap<string, string>,
): void {
  const removed = predecessor.derivation.frontier.entries().some(([writerId]) => !targetTips.has(writerId));
  if (removed) {
    throw new DerivedBasisRebuildRequiredError(predecessor.derivation.derivationRef ?? predecessor.derivation.revision);
  }
}

function resolveStrandBase(
  lane: string,
  spec: Readonly<{
    readonly writerIds: readonly string[];
    readonly strandBase: ConeFrontier | undefined;
    readonly fallback: ConeFrontier;
  }>,
): ConeFrontier {
  if (spec.strandBase !== undefined) {
    if (!(spec.strandBase instanceof ConeFrontier)) {
      throw new ConeRecordError('strandBase must be a ConeFrontier', {
        code: 'E_CONE_RECORD_CORRUPT',
        context: { lane },
      });
    }
    return spec.strandBase;
  }
  if (spec.writerIds.some((writerId) => MintId.decode(writerId).strandId !== null)) {
    throw new ConeRecordError('Deriving a frontier containing strand writers requires an explicit strandBase ConeFrontier', {
      code: 'E_STRAND_BASE_REQUIRED',
      context: { lane },
    });
  }
  return spec.fallback;
}

function resolveAnchorTarget(ctx: DerivationPlanContext, derivationId: string | undefined): AnchorTarget | null {
  if (derivationId === undefined) {
    return null;
  }
  const validatedId = validateDerivationId(derivationId);
  if (ctx.anchorDerivation === null) {
    throw new ConeRecordError('Anchoring a named derivation requires an anchorDerivation boundary', {
      code: 'E_CONE_RECORD_CORRUPT',
      context: { lane: ctx.lane, derivationId: validatedId },
    });
  }
  return { id: validatedId, anchor: ctx.anchorDerivation };
}

function feedForBudget(feed: ConePatchFeedPort, budget: RecoveryBudgetOptions | undefined): ConePatchFeedPort {
  return budget === undefined ? feed : new MeteredConePatchFeed(feed, budget);
}

function snapshotWriterOrder(writerOrder: readonly string[] | undefined): readonly string[] | undefined {
  return writerOrder === undefined ? undefined : Object.freeze([...writerOrder]);
}

function foldedSha(frontier: ConeFrontier, writerId: string): string | null {
  const position = frontier.position(writerId);
  return position === null ? null : position.sha;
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
  const leftRank = rank.get(left) ?? Number.POSITIVE_INFINITY;
  const rightRank = rank.get(right) ?? Number.POSITIVE_INFINITY;
  return leftRank === rightRank ? compareStrings(left, right) : leftRank - rightRank;
}
