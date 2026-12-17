import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import SelectionDirectoryLayout from '../../../retained/SelectionDirectoryLayout.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import type ReferenceAdmissionPolicy from '../../ReferenceAdmissionPolicy.ts';
import requireAddDotOwnership from '../../requireAddDotOwnership.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../state/DerivedBasisAdmissionEpoch.ts';
import type ConeBasis from '../ConeBasis.ts';
import ConeFold from '../ConeFold.ts';
import ConeFoldSession from '../ConeFoldSession.ts';
import type ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import ConeOwnedReferenceMark from '../ConeOwnedReferenceMark.ts';
import ConeRecoveryObstruction from '../ConeRecoveryObstruction.ts';
import type ConeRoot from '../ConeRoot.ts';
import ConeWriterDivergedObstruction from '../ConeWriterDivergedObstruction.ts';
import ConeWriterPosition from '../ConeWriterPosition.ts';
import type StoredConeBasis from '../StoredConeBasis.ts';
import { classifyRecoveryObstruction } from './BaseClockInspector.ts';
import type CausalClosureWitness from './CausalClosureWitness.ts';
import {
  extendBasisWitness,
  reconstructCausalClosure,
  reconstructExactDotMembership,
} from './ConeBasisWitnessExtension.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from './ConeDotPageUnavailableObstruction.ts';
import DotMembershipAssessment, { E_DERIVATION_DOT_REFUTED } from './DotMembershipAssessment.ts';
import {
  firstMissingFrontierWriter,
  firstMissingObservedWriter,
  firstMissingTipWriter,
  foldedSha,
  frontierMatchesTips,
  sameTips,
  writersBehind,
} from './CurrentObservationTips.ts';
import DotPageAwareRecordStore from './DotPageAwareRecordStore.ts';

export {
  firstMissingFrontierWriter,
  firstMissingObservedWriter,
  firstMissingTipWriter,
  frontierMatchesTips,
  sameTips,
  writersBehind,
};
import type ExactDotMembershipWitness from './ExactDotMembershipWitness.ts';
import FoldedConeDelta from './FoldedConeDelta.ts';
import type { SeededWitnessState } from './SeededStoredDeltaWitness.ts';
import VerifiedDerivationRecord from './VerifiedDerivationRecord.ts';
import WitnessedFrontierDerivation from './WitnessedFrontierDerivation.ts';

/** Starting basis and storage state for a bounded delta fold during current-read acquisition (#1484). */
export type DeltaFoldStart = Readonly<{
  readonly baseBasis: ConeBasis;
  readonly baseStored: StoredConeBasis | null;
  readonly reseeded: boolean;
}>;

/** Result of folding only the uncovered delta `(baseBasis.frontier, tipsBefore]` (#1484). */
export type DeltaFoldResult = Readonly<{
  readonly basis: ConeBasis;
  readonly stored: StoredConeBasis | null;
  readonly seed: SeededWitnessState | null;
  readonly dirty: boolean;
}>;

/** Result of witnessing a stored worldline basis or delta, always carrying a `SeededWitnessState` (#1484). */
export type WitnessedDeltaFoldResult = Readonly<{
  readonly basis: ConeBasis;
  readonly stored: StoredConeBasis;
  readonly seed: SeededWitnessState;
  readonly dirty: false;
}>;

/** Shared port context for bounded delta folding and witness assembly (#1484). */
export type DeltaFoldContext = Readonly<{
  readonly lane: string;
  readonly store: ConeRecordStorePort;
  readonly meteredFeed: ConePatchFeedPort;
  readonly admission: ReferenceAdmissionPolicy;
  readonly directory?: SelectionDirectoryLayout;
  readonly chargeBaseHistoryWalk?: (count: number) => void;
}>;

type DeltaProgress = Readonly<{
  readonly frontier: ConeFrontier;
  readonly ownedReferences: ConeOwnedReferenceMark;
  readonly entries: PatchEntry[];
}>;

type DeltaFoldArgs = Readonly<{
  readonly baseBasis: ConeBasis;
  readonly behind: ReadonlyArray<readonly [string, string]>;
  readonly tipsBefore: ReadonlyMap<string, string>;
}>;

/** A folded delta with the basis that holds its extended witness, and the live witnesses of that extension (#1511). */
type WitnessedDelta = Readonly<{
  readonly basis: ConeBasis;
  readonly patchesValidated: number;
  readonly causalClosure: CausalClosureWitness;
  readonly dotMembership: ExactDotMembershipWitness;
}>;

/**
 * Folds only the uncovered writer deltas `(start.baseBasis.frontier, tipsBefore]`
 * under `requireAddDotOwnership` and the metered feed, without re-scanning `[0..H]` (#1484),
 * and extends the base `ConeBasisWitness` across the same delta (#1501).
 */
export async function foldAcquisitionDelta(
  ctx: DeltaFoldContext,
  start: DeltaFoldStart,
  tipsBefore: ReadonlyMap<string, string>,
): Promise<DeltaFoldResult | ConeObstruction> {
  const behind = writersBehind(start.baseBasis.frontier, tipsBefore);
  if (behind.length === 0 && !start.reseeded) {
    return { basis: start.baseBasis, stored: start.baseStored, seed: null, dirty: false };
  }
  const witnessed = await foldWitnessedDelta(ctx, { baseBasis: start.baseBasis, behind, tipsBefore });
  if (witnessed instanceof ConeObstruction) {
    return witnessed;
  }
  return { basis: witnessed.basis, stored: null, seed: null, dirty: true };
}

/**
 * Cold-start worldline delta fold over an epoch-verified on-disk `StoredConeBasis` (`#1484`, `#1501`):
 * the stored basis holds its persisted Layout-8 `ConeBasisWitness`, so a current basis
 * (`behind.length === 0`) is evaluated in `O(1)` with zero `patchAt`/`patchesAfter`/dot-page reads,
 * and a basis that is behind is extended in `O(delta)` via `extendBasisWitness`.
 */
export async function foldAndWitnessStoredDelta(
  ctx: DeltaFoldContext,
  stored: StoredConeBasis,
  tipsBefore: ReadonlyMap<string, string>,
): Promise<WitnessedDeltaFoldResult | ConeObstruction> {
  const behind = writersBehind(stored.basis.frontier, tipsBefore);
  return behind.length === 0
    ? witnessCurrentPersistedBasis(ctx, stored, tipsBefore)
    : await witnessExtendedPersistedBasis(ctx, { stored, behind, tipsBefore });
}

/** Folds `args.behind` writer deltas over `args.baseBasis` and verifies the resulting frontier (#1484). */
async function runDeltaFold(ctx: DeltaFoldContext, args: DeltaFoldArgs): Promise<FoldedConeDelta | ConeObstruction> {
  const session = new ConeFoldSession({
    store: new DotPageAwareRecordStore(ctx.store),
    root: args.baseBasis.root,
    from: args.baseBasis.frontier,
    source: { feed: ctx.meteredFeed, lane: ctx.lane },
    admission: ctx.admission,
    directory: ctx.directory ?? SelectionDirectoryLayout.CURRENT,
  });
  const progress = await foldWriters(ctx, { session, baseBasis: args.baseBasis, behind: args.behind });
  if (progress instanceof ConeObstruction) {
    return progress;
  }
  requireExactFrontier(ctx.lane, progress.frontier, args.tipsBefore);
  return new FoldedConeDelta({
    root: await session.commit(), frontier: progress.frontier,
    ownedReferences: progress.ownedReferences, entries: progress.entries,
  });
}

/** Folds the delta, then extends the base basis witness across it; the basis exists only with that witness (#1511). */
async function foldWitnessedDelta(ctx: DeltaFoldContext, args: DeltaFoldArgs): Promise<WitnessedDelta | ConeObstruction> {
  const folded = await runDeltaFold(ctx, args);
  if (folded instanceof ConeObstruction) { return folded; }
  const extended = await extendBasisWitness(args.baseBasis.witness, {
    entries: folded.entries, frontier: folded.frontier, root: folded.root,
    store: ctx.store, baseFrontier: args.baseBasis.frontier, legacyClockContext: ctx,
  });
  if (extended instanceof ConeObstruction) { return extended; }
  return {
    basis: folded.witnessed(extended.witness), patchesValidated: folded.entries.length,
    causalClosure: extended.causalClosure, dotMembership: extended.dotMembership,
  };
}

type StoredDeltaArgs = Readonly<{
  readonly stored: StoredConeBasis;
  readonly behind: ReadonlyArray<readonly [string, string]>;
  readonly tipsBefore: ReadonlyMap<string, string>;
}>;

type WitnessedBasisCheck = Readonly<{
  readonly basis: ConeBasis;
  readonly tipsBefore: ReadonlyMap<string, string>;
  readonly causalClosure: CausalClosureWitness;
  readonly dotMembership: ExactDotMembershipWitness;
}>;

function witnessCurrentPersistedBasis(
  ctx: DeltaFoldContext, stored: StoredConeBasis, tipsBefore: ReadonlyMap<string, string>,
): WitnessedDeltaFoldResult {
  const { basis } = stored;
  const causalClosure = reconstructCausalClosure(basis.witness, basis.frontier);
  const dotMembership = reconstructExactDotMembership(basis.witness);
  rejectPositivelyRefutedDots(ctx.lane, { basis, tipsBefore, causalClosure, dotMembership });
  const witness = buildWitnessedDeltaRecord(ctx, {
    predecessorRevision: stored.revision, patchesValidated: 0, storedNext: stored, causalClosure, dotMembership,
  });
  return { basis, stored, seed: Object.freeze({ witness }), dirty: false };
}

/** Validates dot refutation, persists the immutable basis tree, and wraps the witnessed delta seed (#1484). */
async function witnessExtendedPersistedBasis(
  ctx: DeltaFoldContext, args: StoredDeltaArgs,
): Promise<WitnessedDeltaFoldResult | ConeObstruction> {
  const { stored, behind, tipsBefore } = args;
  const witnessed = await foldWitnessedDelta(ctx, { baseBasis: stored.basis, behind, tipsBefore });
  if (witnessed instanceof ConeObstruction) { return witnessed; }
  const { basis, patchesValidated, causalClosure, dotMembership } = witnessed;
  rejectPositivelyRefutedDots(ctx.lane, { basis, tipsBefore, causalClosure, dotMembership });
  const storedNext = await ctx.store.storeBasis(basis);
  const witness = buildWitnessedDeltaRecord(ctx, {
    predecessorRevision: stored.revision, patchesValidated, storedNext, causalClosure, dotMembership,
  });
  return { basis, stored: storedNext, seed: Object.freeze({ witness }), dirty: false };
}

function rejectPositivelyRefutedDots(lane: string, check: WitnessedBasisCheck): void {
  const assessment = DotMembershipAssessment.evaluate({
    frontier: check.basis.frontier,
    causalClosure: check.causalClosure,
    dotMembership: check.dotMembership,
    liveTips: check.tipsBefore,
  });
  if (assessment.status === 'positively-refuted') {
    throw new ConeRecordError('Current read derivation has a positively refuted dot observation', {
      code: E_DERIVATION_DOT_REFUTED,
      context: { lane },
    });
  }
}

function buildWitnessedDeltaRecord(
  ctx: DeltaFoldContext,
  args: Readonly<{
    readonly predecessorRevision: string;
    readonly patchesValidated: number;
    readonly storedNext: StoredConeBasis;
    readonly causalClosure: CausalClosureWitness;
    readonly dotMembership: ExactDotMembershipWitness;
  }>,
): WitnessedFrontierDerivation {
  const derivation = new VerifiedDerivationRecord({
    lane: ctx.lane,
    derivationId: null,
    derivationRef: null,
    stored: args.storedNext,
    admissionLaw: DERIVED_BASIS_ADMISSION_EPOCH,
    derivationLaw: ctx.store.recordLayout().trim(),
    predecessorRevision: args.predecessorRevision,
    patchesValidated: args.patchesValidated,
  });
  return new WitnessedFrontierDerivation({
    derivation,
    causalClosure: args.causalClosure,
    dotMembership: args.dotMembership,
  });
}

async function foldWriters(
  ctx: DeltaFoldContext,
  run: Readonly<{ readonly session: ConeFoldSession; readonly baseBasis: ConeBasis; readonly behind: ReadonlyArray<readonly [string, string]> }>,
): Promise<DeltaProgress | ConeObstruction> {
  let progress: DeltaProgress = { frontier: run.baseBasis.frontier, ownedReferences: run.baseBasis.ownedReferences, entries: [] };
  for (const [writerId, tipSha] of run.behind) {
    const next = await foldWriter(ctx, { session: run.session, baseRoot: run.baseBasis.root, progress, writerId, tipSha });
    if (next instanceof ConeObstruction) { return next; }
    progress = next;
  }
  return progress;
}

async function foldWriter(
  ctx: DeltaFoldContext,
  run: Readonly<{ readonly session: ConeFoldSession; readonly baseRoot: ConeRoot; readonly progress: DeltaProgress; readonly writerId: string; readonly tipSha: string }>,
): Promise<DeltaProgress | ConeObstruction> {
  const fromSha = foldedSha(run.progress.frontier, run.writerId);
  const range = await ctx.meteredFeed.patchesAfter(ctx.lane, run.writerId, { fromSha, toSha: run.tipSha });
  if (range instanceof ConeWriterDivergedObstruction) { return range; }
  return await foldEntries(run.session, { start: run.progress, entries: range.entries, baseRoot: run.baseRoot });
}

async function foldEntries(
  session: ConeFoldSession,
  batch: Readonly<{ readonly start: DeltaProgress; readonly entries: readonly PatchEntry[]; readonly baseRoot: ConeRoot }>,
): Promise<DeltaProgress | ConeObstruction> {
  let progress = batch.start;
  for (const entry of batch.entries) {
    requireAddDotOwnership(entry.patch);
    const outcome = await foldOneEntry(session, { entry, baseRoot: batch.baseRoot });
    if (outcome instanceof ConeObstruction) { return outcome; }
    progress.entries.push(entry);
    progress = advanceDeltaProgress(session, progress, entry);
  }
  return progress;
}

async function foldOneEntry(
  session: ConeFoldSession,
  step: Readonly<{ readonly entry: PatchEntry; readonly baseRoot: ConeRoot }>,
): Promise<ConeObstruction | null> {
  try {
    const outcome = await ConeFold.fold(session, step.entry);
    return outcome instanceof ConeObstruction ? classifyFoldObstruction(outcome) : null;
  } catch (error) {
    if (error instanceof ConeRecordError && error.code === E_CONE_DOT_PAGE_UNAVAILABLE) {
      return new ConeDotPageUnavailableObstruction({ root: step.baseRoot, detail: error.message });
    }
    throw error;
  }
}

function classifyFoldObstruction(outcome: ConeObstruction): ConeObstruction {
  return outcome instanceof ConeRecoveryObstruction ? classifyRecoveryObstruction(outcome) : outcome;
}

function advanceDeltaProgress(session: ConeFoldSession, progress: DeltaProgress, entry: PatchEntry): DeltaProgress {
  const position = new ConeWriterPosition(entry.sha, entry.patch.lamport);
  const ownedReferences = session.admission.attachesOwnedReference(entry.patch)
    ? ConeOwnedReferenceMark.HELD
    : progress.ownedReferences;
  return { frontier: progress.frontier.advanced(entry.patch.writer, position), ownedReferences, entries: progress.entries };
}

function requireExactFrontier(lane: string, actual: ConeFrontier, expected: ReadonlyMap<string, string>): void {
  if (!frontierMatchesTips(actual, expected)) {
    throw new ConeRecordError('Current read delta fold did not match the sampled frontier', {
      code: 'E_CONE_REBUILD_FRONTIER', context: { lane },
    });
  }
}
