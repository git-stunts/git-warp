import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import SelectionDirectoryLayout from '../../../retained/SelectionDirectoryLayout.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import { EventId } from '../../../utils/EventId.ts';
import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import type ReferenceAdmissionPolicy from '../../ReferenceAdmissionPolicy.ts';
import requireAddDotOwnership from '../../requireAddDotOwnership.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../state/DerivedBasisAdmissionEpoch.ts';
import ConeBasis from '../ConeBasis.ts';
import type ConeBasisWitness from '../ConeBasisWitness.ts';
import ConeFold from '../ConeFold.ts';
import ConeFoldSession from '../ConeFoldSession.ts';
import ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import ConeOwnedReferenceMark from '../ConeOwnedReferenceMark.ts';
import ConeRecoveryObstruction from '../ConeRecoveryObstruction.ts';
import type ConeRoot from '../ConeRoot.ts';
import ConeWriterDivergedObstruction from '../ConeWriterDivergedObstruction.ts';
import ConeWriterPosition from '../ConeWriterPosition.ts';
import type StoredConeBasis from '../StoredConeBasis.ts';
import {
  classifyRecoveryObstruction,
  inspectReferencedBaseClocks,
} from './BaseClockInspector.ts';
import CausalClosureWitness from './CausalClosureWitness.ts';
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
import ExactDotMembershipWitness from './ExactDotMembershipWitness.ts';
import {
  type SeededWitnessState,
  withoutInspectedWriters,
} from './SeededStoredDeltaWitness.ts';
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

/** Committed delta basis and the exact delta entries folded to produce it (#1484). */
export type FoldedDelta = Readonly<{
  readonly basis: ConeBasis;
  readonly entries: readonly PatchEntry[];
}>;

type DeltaProgress = Readonly<{
  readonly frontier: ConeFrontier;
  readonly ownedReferences: ConeOwnedReferenceMark;
  readonly entries: PatchEntry[];
}>;

/**
 * Folds only the uncovered writer deltas `(start.baseBasis.frontier, tipsBefore]`
 * under `requireAddDotOwnership` and the metered feed, without re-scanning `[0..H]` (#1484).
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
  const folded = await runDeltaFold(ctx, { baseBasis: start.baseBasis, behind, tipsBefore });
  if (folded instanceof ConeObstruction) {
    return folded;
  }
  const basis = await attachNonWorldlineWitness(ctx, start.baseBasis, folded);
  if (basis instanceof ConeObstruction) {
    return basis;
  }
  return { basis, stored: null, seed: null, dirty: true };
}

/**
 * Cold-start worldline delta fold over an epoch-verified on-disk `StoredConeBasis` (`#1484`, `#1501`):
 * when the stored basis carries persisted Layout-8 `ConeBasisWitness` metadata, evaluates current
 * bases (`behind.length === 0`) in `O(1)` with zero `patchAt`/`patchesAfter`/dot-page reads and
 * extends behind bases in `O(delta)` via `extendBasisWitness`. Synthetic in-memory bases with
 * `witness === null` fall back to tip-patch and on-demand `BaseClockInspector` witnessing.
 */
export async function foldAndWitnessStoredDelta(
  ctx: DeltaFoldContext,
  stored: StoredConeBasis,
  tipsBefore: ReadonlyMap<string, string>,
): Promise<WitnessedDeltaFoldResult | ConeObstruction> {
  const behind = writersBehind(stored.basis.frontier, tipsBefore);
  if (stored.basis.witness !== null) {
    return await witnessWithPersistedMetadata(ctx, { stored, witness: stored.basis.witness, behind, tipsBefore });
  }
  if (behind.length === 0) {
    return await witnessCurrentStoredBasis(ctx, stored, tipsBefore);
  }
  const folded = await runDeltaFold(ctx, { baseBasis: stored.basis, behind, tipsBefore });
  if (folded instanceof ConeObstruction) { return folded; }
  return await attachStoredDeltaWitnesses(ctx, { stored, folded, tipsBefore, storeNext: true });
}

/** Folds `args.behind` writer deltas over `args.baseBasis` and verifies the resulting frontier (#1484). */
export async function runDeltaFold(
  ctx: DeltaFoldContext,
  args: Readonly<{
    readonly baseBasis: ConeBasis;
    readonly behind: ReadonlyArray<readonly [string, string]>;
    readonly tipsBefore: ReadonlyMap<string, string>;
  }>,
): Promise<FoldedDelta | ConeObstruction> {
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
  const basis = new ConeBasis(await session.commit(), progress.frontier, progress.ownedReferences);
  return { basis, entries: progress.entries };
}

/** Validates dot refutation, persists the immutable basis tree, and wraps the witnessed delta seed (#1484). */
export async function finalizeWitnessedDelta(
  ctx: DeltaFoldContext,
  args: Readonly<{
    readonly predecessorRevision: string;
    readonly patchesValidated: number;
    readonly folded: FoldedDelta;
    readonly tipsBefore: ReadonlyMap<string, string>;
    readonly causalClosure: CausalClosureWitness;
    readonly dotMembership: ExactDotMembershipWitness;
    readonly uninspectedBaseFrontier: ConeFrontier;
  }>,
): Promise<WitnessedDeltaFoldResult> {
  rejectPositivelyRefutedDots(ctx.lane, args);
  const storedNext = await ctx.store.storeBasis(args.folded.basis);
  const witness = buildWitnessedDeltaRecord(ctx, { ...args, storedNext });
  const seed: SeededWitnessState = Object.freeze({ witness, uninspectedBaseFrontier: args.uninspectedBaseFrontier });
  return { basis: args.folded.basis, stored: storedNext, seed, dirty: false };
}

type StoredDeltaWitnessArgs = Readonly<{
  readonly stored: StoredConeBasis;
  readonly folded: FoldedDelta;
  readonly tipsBefore: ReadonlyMap<string, string>;
  readonly storeNext: boolean;
}>;

async function attachNonWorldlineWitness(
  ctx: DeltaFoldContext,
  baseBasis: ConeBasis,
  folded: FoldedDelta,
): Promise<ConeBasis | ConeObstruction> {
  if (baseBasis.witness === null) {
    return folded.basis;
  }
  const extended = await extendBasisWitness(baseBasis.witness, {
    entries: folded.entries, frontier: folded.basis.frontier, root: folded.basis.root,
    store: ctx.store, baseFrontier: baseBasis.frontier, legacyClockContext: ctx,
  });
  if (extended instanceof ConeObstruction) {
    return extended;
  }
  return new ConeBasis(folded.basis.root, folded.basis.frontier, folded.basis.ownedReferences, extended.witness);
}

type PersistedMetadataArgs = Readonly<{
  readonly stored: StoredConeBasis;
  readonly witness: ConeBasisWitness;
  readonly behind: ReadonlyArray<readonly [string, string]>;
  readonly tipsBefore: ReadonlyMap<string, string>;
}>;

async function witnessWithPersistedMetadata(
  ctx: DeltaFoldContext, args: PersistedMetadataArgs,
): Promise<WitnessedDeltaFoldResult | ConeObstruction> {
  return args.behind.length === 0
    ? witnessCurrentPersistedBasis(ctx, args)
    : await witnessExtendedPersistedBasis(ctx, args);
}

function witnessCurrentPersistedBasis(ctx: DeltaFoldContext, args: PersistedMetadataArgs): WitnessedDeltaFoldResult {
  return finalizeExistingStoredWitness(ctx, {
    stored: args.stored, folded: { basis: args.stored.basis, entries: [] }, tipsBefore: args.tipsBefore,
    causalClosure: reconstructCausalClosure(args.witness, args.stored.basis.frontier),
    dotMembership: reconstructExactDotMembership(args.witness), uninspectedBaseFrontier: ConeFrontier.empty(),
  });
}

async function witnessExtendedPersistedBasis(
  ctx: DeltaFoldContext, args: PersistedMetadataArgs,
): Promise<WitnessedDeltaFoldResult | ConeObstruction> {
  const folded = await runDeltaFold(ctx, { baseBasis: args.stored.basis, behind: args.behind, tipsBefore: args.tipsBefore });
  if (folded instanceof ConeObstruction) { return folded; }
  const extended = await extendBasisWitness(args.witness, {
    entries: folded.entries, frontier: folded.basis.frontier, root: folded.basis.root,
    store: ctx.store, baseFrontier: args.stored.basis.frontier, legacyClockContext: ctx,
  });
  if (extended instanceof ConeObstruction) { return extended; }
  const basis = new ConeBasis(folded.basis.root, folded.basis.frontier, folded.basis.ownedReferences, extended.witness);
  return await finalizeWitnessedDelta(ctx, {
    predecessorRevision: args.stored.revision, patchesValidated: folded.entries.length,
    folded: { basis, entries: folded.entries }, tipsBefore: args.tipsBefore,
    causalClosure: extended.causalClosure, dotMembership: extended.dotMembership,
    uninspectedBaseFrontier: ConeFrontier.empty(),
  });
}

async function witnessCurrentStoredBasis(
  ctx: DeltaFoldContext, stored: StoredConeBasis, tipsBefore: ReadonlyMap<string, string>,
): Promise<WitnessedDeltaFoldResult | ConeObstruction> {
  if (stored.basis.frontier.writerCount === 0) { return await emptyWitnessedStoredResult(ctx, stored); }
  const tipEntries = await readFrontierTipEntries(ctx, stored.basis.frontier);
  if (tipEntries instanceof ConeObstruction) { return tipEntries; }
  return await attachStoredDeltaWitnesses(ctx, { stored, folded: { basis: stored.basis, entries: tipEntries }, tipsBefore, storeNext: false });
}

async function emptyWitnessedStoredResult(ctx: DeltaFoldContext, stored: StoredConeBasis): Promise<WitnessedDeltaFoldResult> {
  const dotMembership = await ExactDotMembershipWitness.fromGenesis([], ctx.store, stored.basis.root);
  const causalClosure = CausalClosureWitness.fromBaseAndDelta({
    baseClockCounters: new Map(), entries: [], frontier: stored.basis.frontier,
  });
  const witness = buildWitnessedDeltaRecord(ctx, {
    predecessorRevision: stored.revision, patchesValidated: 0, storedNext: stored, causalClosure, dotMembership,
  });
  return { basis: stored.basis, stored, seed: Object.freeze({ witness, uninspectedBaseFrontier: ConeFrontier.empty() }), dirty: false };
}

async function readFrontierTipEntries(ctx: DeltaFoldContext, frontier: ConeFrontier): Promise<readonly PatchEntry[] | ConeObstruction> {
  const entries: PatchEntry[] = [];
  for (const [writerId, position] of frontier.entries()) {
    const entry = await ctx.meteredFeed.patchAt(ctx.lane, new EventId(position.lamport, writerId, position.sha, 0));
    if (entry instanceof ConeRecoveryObstruction) { return classifyRecoveryObstruction(entry); }
    entries.push(entry);
  }
  return entries;
}

async function attachStoredDeltaWitnesses(
  ctx: DeltaFoldContext,
  args: StoredDeltaWitnessArgs,
): Promise<WitnessedDeltaFoldResult | ConeObstruction> {
  const { stored, folded, tipsBefore } = args;
  const dotMembership = await buildDeltaDotMembership(ctx.store, folded.entries, folded.basis.root);
  if (dotMembership instanceof ConeObstruction) { return dotMembership; }
  const inspected = await inspectReferencedBaseClocks(ctx, {
    baseFrontier: stored.basis.frontier, root: folded.basis.root, entries: folded.entries, dotMembership,
  });
  if (inspected instanceof ConeObstruction) { return inspected; }
  const causalClosure = CausalClosureWitness.fromBaseAndDelta({
    baseClockCounters: inspected.clocks, baseWitnessedLamports: inspected.witnessedLamports,
    entries: folded.entries, frontier: folded.basis.frontier,
  });
  const uninspectedBaseFrontier = withoutInspectedWriters(stored.basis.frontier, inspected.inspectedWriters);
  if (!args.storeNext) {
    return finalizeExistingStoredWitness(ctx, { stored, folded, tipsBefore, causalClosure, dotMembership, uninspectedBaseFrontier });
  }
  return await finalizeWitnessedDelta(ctx, {
    predecessorRevision: stored.revision, patchesValidated: folded.entries.length, folded, tipsBefore,
    causalClosure, dotMembership, uninspectedBaseFrontier,
  });
}

function finalizeExistingStoredWitness(
  ctx: DeltaFoldContext,
  args: Readonly<{
    readonly stored: StoredConeBasis;
    readonly folded: FoldedDelta;
    readonly tipsBefore: ReadonlyMap<string, string>;
    readonly causalClosure: CausalClosureWitness;
    readonly dotMembership: ExactDotMembershipWitness;
    readonly uninspectedBaseFrontier: ConeFrontier;
  }>,
): WitnessedDeltaFoldResult {
  rejectPositivelyRefutedDots(ctx.lane, args);
  const witness = buildWitnessedDeltaRecord(ctx, {
    predecessorRevision: args.stored.revision,
    patchesValidated: args.folded.entries.length,
    storedNext: args.stored,
    causalClosure: args.causalClosure,
    dotMembership: args.dotMembership,
  });
  const seed: SeededWitnessState = Object.freeze({ witness, uninspectedBaseFrontier: args.uninspectedBaseFrontier });
  return { basis: args.folded.basis, stored: args.stored, seed, dirty: false };
}

function rejectPositivelyRefutedDots(
  lane: string,
  args: Readonly<{
    readonly folded: FoldedDelta;
    readonly tipsBefore: ReadonlyMap<string, string>;
    readonly causalClosure: CausalClosureWitness;
    readonly dotMembership: ExactDotMembershipWitness;
  }>,
): void {
  const assessment = DotMembershipAssessment.evaluate({
    frontier: args.folded.basis.frontier,
    causalClosure: args.causalClosure,
    dotMembership: args.dotMembership,
    liveTips: args.tipsBefore,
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

async function buildDeltaDotMembership(
  store: ConeRecordStorePort,
  entries: readonly PatchEntry[],
  root: ConeRoot,
): Promise<ExactDotMembershipWitness | ConeDotPageUnavailableObstruction> {
  try {
    return await ExactDotMembershipWitness.fromGenesis(entries, store, root);
  } catch (error) {
    if (error instanceof ConeRecordError && error.code === E_CONE_DOT_PAGE_UNAVAILABLE) {
      return new ConeDotPageUnavailableObstruction({ root, detail: error.message });
    }
    throw error;
  }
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
