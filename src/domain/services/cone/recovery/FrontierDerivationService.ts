import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import MintId from '../../../crdt/MintId.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import { validateDerivationId } from '../../../utils/ConeRefLayout.ts';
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
import ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import ConeOwnedReferenceMark from '../ConeOwnedReferenceMark.ts';
import ConeWriterDivergedObstruction from '../ConeWriterDivergedObstruction.ts';
import ConeWriterPosition from '../ConeWriterPosition.ts';
import type StoredConeBasis from '../StoredConeBasis.ts';
import CausalClosureWitness from './CausalClosureWitness.ts';
import ExactDotMembershipWitness from './ExactDotMembershipWitness.ts';
import { requireLawIdentity } from './HistoricalVerificationStatus.ts';
import VerifiedDerivationRecord from './VerifiedDerivationRecord.ts';
import WitnessedFrontierDerivation from './WitnessedFrontierDerivation.ts';

/** Callback that anchors a stored basis under `refs/warp/<lane>/cone/derivations/<id>`. */
export type AnchorDerivationRef = (derivationId: string, stored: StoredConeBasis) => Promise<string>;

export type FrontierDerivationServiceOptions = Readonly<{
  readonly lane: string;
  readonly store: ConeRecordStorePort;
  readonly feed: ConePatchFeedPort;
  readonly admission?: ReferenceAdmissionPolicy;
  readonly anchorDerivation?: AnchorDerivationRef;
}>;

export type VerifyFrontierRequest = Readonly<{
  readonly frontier: ReadonlyMap<string, string>;
  readonly derivationId?: string;
  readonly admissionLaw?: string;
  readonly derivationLaw?: string;
  readonly strandBase?: ConeFrontier;
  readonly writerOrder?: readonly string[];
  readonly onBeforeFinalize?: () => Promise<void>;
}>;

type AnchorTarget = Readonly<{
  readonly id: string;
  readonly anchor: AnchorDerivationRef;
}>;

type DerivationPlan = Readonly<{
  readonly frontier: ReadonlyMap<string, string>;
  readonly anchorTarget: AnchorTarget | null;
  readonly admissionLaw: string;
  readonly derivationLaw: string;
  readonly strandBase: ConeFrontier;
  readonly writerOrder: readonly string[] | undefined;
}>;

type FoldProgress = Readonly<{
  readonly frontier: ConeFrontier;
  readonly ownedReferences: ConeOwnedReferenceMark;
  readonly validated: number;
  readonly entries: PatchEntry[];
}>;

type DerivedFrontier = Readonly<{
  readonly derivation: VerifiedDerivationRecord;
  readonly entries: readonly PatchEntry[];
}>;

/** Replays a pinned frontier from genesis into an immutable verified derivation record (#1479). */
export default class FrontierDerivationService {
  readonly #lane: string;
  readonly #store: ConeRecordStorePort;
  readonly #feed: ConePatchFeedPort;
  readonly #admission: ReferenceAdmissionPolicy;
  readonly #anchorDerivation: AnchorDerivationRef | null;

  constructor(options: FrontierDerivationServiceOptions) {
    validateGraphName(options.lane);
    this.#lane = options.lane;
    this.#store = options.store;
    this.#feed = options.feed;
    this.#admission = options.admission ?? ReferenceAdmissionPolicy.CURRENT;
    this.#anchorDerivation = options.anchorDerivation ?? null;
    Object.freeze(this);
  }

  /** Replays `[0..request.frontier]` from genesis without reading or mutating `cone/head`. */
  async verifyFrontier(request: VerifyFrontierRequest): Promise<VerifiedDerivationRecord | ConeObstruction> {
    const derived = await this.#derive(request);
    return derived instanceof ConeObstruction ? derived : derived.derivation;
  }

  /** Replays `[0..request.frontier]` from genesis and attaches causal-closure and exact dot-membership witnesses (#1481). */
  async verifyWitnessedFrontier(request: VerifyFrontierRequest): Promise<WitnessedFrontierDerivation | ConeObstruction> {
    const derived = await this.#derive(request);
    if (derived instanceof ConeObstruction) {
      return derived;
    }
    const causalClosure = CausalClosureWitness.fromGenesis(derived.entries, derived.derivation.frontier);
    const dotMembership = await ExactDotMembershipWitness.fromGenesis(derived.entries, this.#store, derived.derivation.root);
    return new WitnessedFrontierDerivation({
      derivation: derived.derivation,
      causalClosure,
      dotMembership,
    });
  }

  async #derive(request: VerifyFrontierRequest): Promise<DerivedFrontier | ConeObstruction> {
    const plan = this.#preparePlan(request);
    const session = this.#openSession(plan.strandBase);
    const progress = await this.#foldFrontier(session, plan);
    if (progress instanceof ConeObstruction) {
      return progress;
    }
    requireExactFrontier(this.#lane, progress.frontier, plan.frontier);
    await request.onBeforeFinalize?.();
    const derivation = await this.#persistRecord({ session, progress, ...plan });
    return { derivation, entries: progress.entries };
  }

  #preparePlan(request: VerifyFrontierRequest): DerivationPlan {
    const admissionLaw = requireSupportedAdmissionLaw(this.#lane, request.admissionLaw);
    const derivationLaw = requireLawIdentity(request.derivationLaw ?? this.#store.recordLayout().trim(), 'derivationLaw');
    const frontier = new Map(request.frontier);
    const strandBase = resolveStrandBase(this.#lane, frontier, request.strandBase);
    const derivationId = request.derivationId === undefined ? null : validateDerivationId(request.derivationId);
    return {
      frontier,
      anchorTarget: this.#resolveAnchorTarget(derivationId),
      admissionLaw,
      derivationLaw,
      strandBase,
      writerOrder: request.writerOrder,
    };
  }

  #resolveAnchorTarget(derivationId: string | null): AnchorTarget | null {
    if (derivationId === null) {
      return null;
    }
    if (this.#anchorDerivation === null) {
      throw new ConeRecordError('Anchoring a named derivation requires an anchorDerivation boundary', {
        code: 'E_CONE_RECORD_CORRUPT',
        context: { lane: this.#lane, derivationId },
      });
    }
    return { id: derivationId, anchor: this.#anchorDerivation };
  }

  #openSession(strandBase: ConeFrontier): ConeFoldSession {
    const empty = ConeBasis.empty();
    return new ConeFoldSession({
      store: this.#store,
      root: empty.root,
      from: strandBase,
      source: { feed: this.#feed, lane: this.#lane },
      admission: this.#admission,
    });
  }

  async #foldFrontier(session: ConeFoldSession, plan: DerivationPlan): Promise<FoldProgress | ConeObstruction> {
    let progress = initialProgress();
    for (const [writerId, tipSha] of orderedWriters(plan.frontier, plan.writerOrder)) {
      const next = await this.#foldWriter(session, progress, { writerId, tipSha });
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
    writer: Readonly<{ readonly writerId: string; readonly tipSha: string }>,
  ): Promise<FoldProgress | ConeObstruction> {
    const range = await this.#feed.patchesAfter(this.#lane, writer.writerId, { fromSha: null, toSha: writer.tipSha });
    if (range instanceof ConeWriterDivergedObstruction) {
      return range;
    }
    return await this.#foldEntries(session, progress, range.entries);
  }

  async #foldEntries(
    session: ConeFoldSession,
    progress: FoldProgress,
    entries: readonly PatchEntry[],
  ): Promise<FoldProgress | ConeObstruction> {
    let current = progress;
    for (const entry of entries) {
      requireAddDotOwnership(entry.patch);
      const outcome = await ConeFold.fold(session, entry);
      if (outcome instanceof ConeObstruction) {
        return outcome;
      }
      current.entries.push(entry);
      current = advanceProgress(session, current, entry);
    }
    return current;
  }

  async #persistRecord(args: Readonly<{
    readonly session: ConeFoldSession;
    readonly progress: FoldProgress;
    readonly anchorTarget: AnchorTarget | null;
    readonly admissionLaw: string;
    readonly derivationLaw: string;
  }>): Promise<VerifiedDerivationRecord> {
    const root = await args.session.commit();
    const basis = new ConeBasis(root, args.progress.frontier, args.progress.ownedReferences);
    const stored = await this.#store.storeBasis(basis);
    const derivationRef = args.anchorTarget === null
      ? null
      : await args.anchorTarget.anchor(args.anchorTarget.id, stored);
    return new VerifiedDerivationRecord({
      lane: this.#lane,
      derivationId: args.anchorTarget?.id ?? null,
      derivationRef,
      stored,
      admissionLaw: args.admissionLaw,
      derivationLaw: args.derivationLaw,
      predecessorRevision: null,
      patchesValidated: args.progress.validated,
    });
  }
}

function initialProgress(): FoldProgress {
  const empty = ConeBasis.empty();
  return { frontier: empty.frontier, ownedReferences: empty.ownedReferences, validated: 0, entries: [] };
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

function resolveStrandBase(
  lane: string,
  frontier: ReadonlyMap<string, string>,
  strandBase: ConeFrontier | undefined,
): ConeFrontier {
  if (strandBase !== undefined) {
    if (!(strandBase instanceof ConeFrontier)) {
      throw new ConeRecordError('strandBase must be a ConeFrontier', {
        code: 'E_CONE_RECORD_CORRUPT',
        context: { lane },
      });
    }
    return strandBase;
  }
  if ([...frontier.keys()].some((writerId) => MintId.decode(writerId).strandId !== null)) {
    throw new ConeRecordError('Deriving a frontier containing strand writers requires an explicit strandBase ConeFrontier', {
      code: 'E_STRAND_BASE_REQUIRED',
      context: { lane },
    });
  }
  return ConeBasis.empty().frontier;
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

function orderedWriters(
  frontier: ReadonlyMap<string, string>,
  writerOrder: readonly string[] | undefined,
): Array<readonly [string, string]> {
  const entries = [...frontier];
  if (writerOrder === undefined) {
    return entries.sort(([left], [right]) => compareStrings(left, right));
  }
  const rank = new Map(writerOrder.map((writerId, index) => [writerId, index]));
  return entries.sort(([left], [right]) => compareByRank(rank, left, right));
}

function compareByRank(rank: ReadonlyMap<string, number>, left: string, right: string): number {
  const leftRank = rank.get(left) ?? Number.POSITIVE_INFINITY;
  const rightRank = rank.get(right) ?? Number.POSITIVE_INFINITY;
  return leftRank === rightRank ? compareStrings(left, right) : leftRank - rightRank;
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
