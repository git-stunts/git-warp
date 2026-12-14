import type PatchEntry from '../../../artifacts/PatchEntry.ts';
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
import type ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import ConeOwnedReferenceMark from '../ConeOwnedReferenceMark.ts';
import ConeWriterDivergedObstruction from '../ConeWriterDivergedObstruction.ts';
import ConeWriterPosition from '../ConeWriterPosition.ts';
import type StoredConeBasis from '../StoredConeBasis.ts';
import VerifiedDerivationRecord from './VerifiedDerivationRecord.ts';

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
  readonly writerOrder?: readonly string[];
  readonly onBeforeFinalize?: () => Promise<void>;
}>;

type FoldProgress = Readonly<{
  readonly frontier: ConeFrontier;
  readonly ownedReferences: ConeOwnedReferenceMark;
  readonly validated: number;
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
    const plan = this.#preparePlan(request);
    const session = this.#openSession();
    const progress = await this.#foldFrontier(session, plan);
    if (progress instanceof ConeObstruction) {
      return progress;
    }
    requireExactFrontier(this.#lane, progress.frontier, request.frontier);
    await request.onBeforeFinalize?.();
    return await this.#persistRecord({ session, progress, ...plan });
  }

  #preparePlan(request: VerifyFrontierRequest): Readonly<{
    readonly frontier: ReadonlyMap<string, string>;
    readonly derivationId: string | null;
    readonly admissionLaw: string;
    readonly derivationLaw: string;
    readonly writerOrder: readonly string[] | undefined;
  }> {
    const derivationId = request.derivationId === undefined ? null : validateDerivationId(request.derivationId);
    this.#requireAnchorIfNamed(derivationId);
    return {
      frontier: request.frontier,
      derivationId,
      admissionLaw: request.admissionLaw ?? DERIVED_BASIS_ADMISSION_EPOCH,
      derivationLaw: request.derivationLaw ?? this.#store.recordLayout(),
      writerOrder: request.writerOrder,
    };
  }

  #requireAnchorIfNamed(derivationId: string | null): void {
    if (derivationId !== null && this.#anchorDerivation === null) {
      throw new ConeRecordError('Anchoring a named derivation requires an anchorDerivation boundary', {
        code: 'E_CONE_RECORD_CORRUPT',
        context: { lane: this.#lane, derivationId },
      });
    }
  }

  #openSession(): ConeFoldSession {
    const empty = ConeBasis.empty();
    return new ConeFoldSession({
      store: this.#store,
      root: empty.root,
      from: empty.frontier,
      source: { feed: this.#feed, lane: this.#lane },
      admission: this.#admission,
    });
  }

  async #foldFrontier(
    session: ConeFoldSession,
    plan: Readonly<{
      readonly frontier: ReadonlyMap<string, string>;
      readonly admissionLaw: string;
      readonly writerOrder: readonly string[] | undefined;
    }>,
  ): Promise<FoldProgress | ConeObstruction> {
    let progress = initialProgress();
    for (const [writerId, tipSha] of orderedWriters(plan.frontier, plan.writerOrder)) {
      const next = await this.#foldWriter(session, progress, { writerId, tipSha, admissionLaw: plan.admissionLaw });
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
    writer: Readonly<{ readonly writerId: string; readonly tipSha: string; readonly admissionLaw: string }>,
  ): Promise<FoldProgress | ConeObstruction> {
    const range = await this.#feed.patchesAfter(this.#lane, writer.writerId, { fromSha: null, toSha: writer.tipSha });
    if (range instanceof ConeWriterDivergedObstruction) {
      return range;
    }
    return await this.#foldEntries(session, progress, { entries: range.entries, admissionLaw: writer.admissionLaw });
  }

  async #foldEntries(
    session: ConeFoldSession,
    progress: FoldProgress,
    batch: Readonly<{ readonly entries: readonly PatchEntry[]; readonly admissionLaw: string }>,
  ): Promise<FoldProgress | ConeObstruction> {
    let current = progress;
    for (const entry of batch.entries) {
      enforceAdmissionLaw(batch.admissionLaw, entry);
      const outcome = await ConeFold.fold(session, entry);
      if (outcome instanceof ConeObstruction) {
        return outcome;
      }
      current = advanceProgress(session, current, entry);
    }
    return current;
  }

  async #persistRecord(args: Readonly<{
    readonly session: ConeFoldSession;
    readonly progress: FoldProgress;
    readonly derivationId: string | null;
    readonly admissionLaw: string;
    readonly derivationLaw: string;
  }>): Promise<VerifiedDerivationRecord> {
    const root = await args.session.commit();
    const basis = new ConeBasis(root, args.progress.frontier, args.progress.ownedReferences);
    const stored = await this.#store.storeBasis(basis);
    const derivationRef = args.derivationId === null || this.#anchorDerivation === null
      ? null
      : await this.#anchorDerivation(args.derivationId, stored);
    return new VerifiedDerivationRecord({
      lane: this.#lane,
      derivationId: args.derivationId,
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
  return { frontier: empty.frontier, ownedReferences: empty.ownedReferences, validated: 0 };
}

function enforceAdmissionLaw(admissionLaw: string, entry: PatchEntry): void {
  if (admissionLaw === DERIVED_BASIS_ADMISSION_EPOCH) {
    requireAddDotOwnership(entry.patch);
  }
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
