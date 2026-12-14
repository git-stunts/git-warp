import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import PersistenceError from '../../../errors/PersistenceError.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import type ReferenceAdmissionPolicy from '../../ReferenceAdmissionPolicy.ts';
import requireAddDotOwnership from '../../requireAddDotOwnership.ts';
import { DERIVED_BASIS_ADMISSION_EPOCH } from '../../state/DerivedBasisAdmissionEpoch.ts';
import ConeBasis from '../ConeBasis.ts';
import ConeFold from '../ConeFold.ts';
import ConeFoldSession from '../ConeFoldSession.ts';
import ConeFootprint from '../ConeFootprint.ts';
import type ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import ConeOwnedReferenceMark from '../ConeOwnedReferenceMark.ts';
import ConeRecordKey from '../ConeRecordKey.ts';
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
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from './ConeDotPageUnavailableObstruction.ts';
import DotMembershipAssessment, { E_DERIVATION_DOT_REFUTED } from './DotMembershipAssessment.ts';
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

/** Shared port context for bounded delta folding and witness assembly (#1484). */
export type DeltaFoldContext = Readonly<{
  readonly lane: string;
  readonly store: ConeRecordStorePort;
  readonly meteredFeed: ConePatchFeedPort;
  readonly admission: ReferenceAdmissionPolicy;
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
  return { basis: folded.basis, stored: null, seed: null, dirty: true };
}

/**
 * Cold-start worldline delta fold over an epoch-verified on-disk `StoredConeBasis` (`#1484`):
 * reuses `stored` with zero patch reads when current, or folds only `(H, T_1]` and attaches
 * `ExactDotMembershipWitness` + O(1)-base-inspected `CausalClosureWitness` without `[0..H]` replay.
 */
export async function foldAndWitnessStoredDelta(
  ctx: DeltaFoldContext,
  stored: StoredConeBasis,
  tipsBefore: ReadonlyMap<string, string>,
): Promise<DeltaFoldResult | ConeObstruction> {
  const behind = writersBehind(stored.basis.frontier, tipsBefore);
  if (behind.length === 0) {
    return { basis: stored.basis, stored, seed: null, dirty: false };
  }
  const folded = await runDeltaFold(ctx, { baseBasis: stored.basis, behind, tipsBefore });
  if (folded instanceof ConeObstruction) {
    return folded;
  }
  return await attachStoredDeltaWitnesses(ctx, { stored, folded, tipsBefore });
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
    store: ctx.store,
    root: args.baseBasis.root,
    from: args.baseBasis.frontier,
    source: { feed: ctx.meteredFeed, lane: ctx.lane },
    admission: ctx.admission,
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
): Promise<DeltaFoldResult> {
  rejectPositivelyRefutedDots(ctx.lane, args);
  const storedNext = await ctx.store.storeBasis(args.folded.basis);
  const witness = buildWitnessedDeltaRecord(ctx, { ...args, storedNext });
  const seed: SeededWitnessState = Object.freeze({ witness, uninspectedBaseFrontier: args.uninspectedBaseFrontier });
  return { basis: args.folded.basis, stored: storedNext, seed, dirty: false };
}

/** Writers whose tip in `tips` differs from `frontier`, sorted by writer ID (#1484). */
export function writersBehind(frontier: ConeFrontier, tips: ReadonlyMap<string, string>): Array<readonly [string, string]> {
  return [...tips]
    .filter(([writerId, tipSha]) => foldedSha(frontier, writerId) !== tipSha)
    .sort(([left], [right]) => compareStrings(left, right));
}

/** True iff `frontier` covers the exact same writer set and tip SHAs as `tips`. */
export function frontierMatchesTips(frontier: ConeFrontier, tips: ReadonlyMap<string, string>): boolean {
  const entries = frontier.entries();
  return entries.length === tips.size
    && entries.every(([writer, position]) => tips.get(writer) === position.sha);
}

/** True iff two writer-tip maps contain the exact same writers and tip SHAs. */
export function sameTips(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const [writer, sha] of left) {
    if (right.get(writer) !== sha) {
      return false;
    }
  }
  return true;
}

/** First writer in sorted order present in `frontier` yet absent from `tips`, or null. */
export function firstMissingFrontierWriter(
  frontier: ConeFrontier | undefined,
  tips: ReadonlyMap<string, string>,
): string | null {
  if (frontier === undefined) {
    return null;
  }
  const missing = frontier.entries().find(([writerId]) => !tips.has(writerId));
  return missing === undefined ? null : missing[0];
}

/** First writer in sorted order present in `before` yet absent from `after`, or null. */
export function firstMissingTipWriter(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): string | null {
  const missing = [...before.keys()].filter((writerId) => !after.has(writerId)).sort(compareStrings);
  return missing[0] ?? null;
}

/** First writer in sorted order present in `observed` yet absent from `tips`, or null. */
export function firstMissingObservedWriter(
  observed: ReadonlySet<string>,
  tips: ReadonlyMap<string, string>,
): string | null {
  const missing = [...observed].filter((writerId) => !tips.has(writerId)).sort(compareStrings);
  return missing[0] ?? null;
}

type StoredDeltaWitnessArgs = Readonly<{
  readonly stored: StoredConeBasis;
  readonly folded: FoldedDelta;
  readonly tipsBefore: ReadonlyMap<string, string>;
}>;

async function attachStoredDeltaWitnesses(
  ctx: DeltaFoldContext,
  args: StoredDeltaWitnessArgs,
): Promise<DeltaFoldResult | ConeObstruction> {
  const { stored, folded, tipsBefore } = args;
  const dotMembership = await buildDeltaDotMembership(ctx.store, folded.entries, folded.basis.root);
  if (dotMembership instanceof ConeObstruction) {
    return dotMembership;
  }
  const inspected = await inspectReferencedBaseClocks(ctx, {
    baseFrontier: stored.basis.frontier, root: folded.basis.root, entries: folded.entries, dotMembership,
  });
  if (inspected instanceof ConeObstruction) {
    return inspected;
  }
  const causalClosure = CausalClosureWitness.fromBaseAndDelta({
    baseClockCounters: inspected.clocks, entries: folded.entries, frontier: folded.basis.frontier,
  });
  return await finalizeWitnessedDelta(ctx, {
    predecessorRevision: stored.revision, patchesValidated: folded.entries.length, folded, tipsBefore,
    causalClosure, dotMembership,
    uninspectedBaseFrontier: withoutInspectedWriters(stored.basis.frontier, inspected.inspectedWriters),
  });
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
  run: Readonly<{
    readonly session: ConeFoldSession;
    readonly baseBasis: ConeBasis;
    readonly behind: ReadonlyArray<readonly [string, string]>;
  }>,
): Promise<DeltaProgress | ConeObstruction> {
  let progress: DeltaProgress = { frontier: run.baseBasis.frontier, ownedReferences: run.baseBasis.ownedReferences, entries: [] };
  for (const [writerId, tipSha] of run.behind) {
    const next = await foldWriter(ctx, { session: run.session, baseRoot: run.baseBasis.root, progress, writerId, tipSha });
    if (next instanceof ConeObstruction) {
      return next;
    }
    progress = next;
  }
  return progress;
}

async function foldWriter(
  ctx: DeltaFoldContext,
  run: Readonly<{
    readonly session: ConeFoldSession;
    readonly baseRoot: ConeRoot;
    readonly progress: DeltaProgress;
    readonly writerId: string;
    readonly tipSha: string;
  }>,
): Promise<DeltaProgress | ConeObstruction> {
  const fromSha = foldedSha(run.progress.frontier, run.writerId);
  const range = await ctx.meteredFeed.patchesAfter(ctx.lane, run.writerId, { fromSha, toSha: run.tipSha });
  if (range instanceof ConeWriterDivergedObstruction) {
    return range;
  }
  return await foldEntries(ctx.store, run.session, { start: run.progress, entries: range.entries, baseRoot: run.baseRoot });
}

async function foldEntries(
  store: ConeRecordStorePort,
  session: ConeFoldSession,
  batch: Readonly<{ readonly start: DeltaProgress; readonly entries: readonly PatchEntry[]; readonly baseRoot: ConeRoot }>,
): Promise<DeltaProgress | ConeObstruction> {
  let progress = batch.start;
  for (const entry of batch.entries) {
    requireAddDotOwnership(entry.patch);
    const outcome = await foldOneEntry(store, session, { entry, baseRoot: batch.baseRoot });
    if (outcome instanceof ConeObstruction) {
      return outcome;
    }
    progress.entries.push(entry);
    progress = advanceDeltaProgress(session, progress, entry);
  }
  return progress;
}

async function foldOneEntry(
  store: ConeRecordStorePort,
  session: ConeFoldSession,
  step: Readonly<{ readonly entry: PatchEntry; readonly baseRoot: ConeRoot }>,
): Promise<ConeObstruction | null> {
  try {
    const outcome = await ConeFold.fold(session, step.entry);
    return outcome instanceof ConeObstruction ? classifyFoldObstruction(outcome) : null;
  } catch (error) {
    if (error instanceof PersistenceError) {
      const missing = await detectMissingDotPage(store, step, error);
      if (missing !== null) {
        return missing;
      }
    }
    throw error;
  }
}

async function detectMissingDotPage(
  store: ConeRecordStorePort,
  step: Readonly<{ readonly entry: PatchEntry; readonly baseRoot: ConeRoot }>,
  error: PersistenceError,
): Promise<ConeDotPageUnavailableObstruction | null> {
  if (error.code !== PersistenceError.E_MISSING_OBJECT) {
    return null;
  }
  return await probeMissingDotPages(store, step.entry, { baseRoot: step.baseRoot, detail: error.message });
}

async function probeMissingDotPages(
  store: ConeRecordStorePort,
  entry: PatchEntry,
  info: Readonly<{ readonly baseRoot: ConeRoot; readonly detail: string }>,
): Promise<ConeDotPageUnavailableObstruction | null> {
  const dotKeys = ConeFootprint.of(entry.patch)
    .dotPages()
    .map((page) => ConeRecordKey.forDotPage(page.set, page.writerId, page.pageIndex));
  if (dotKeys.length === 0) {
    return null;
  }
  try {
    await store.readRecords(info.baseRoot, dotKeys);
    return null;
  } catch (probeError) {
    if (probeError instanceof PersistenceError && probeError.code === PersistenceError.E_MISSING_OBJECT) {
      return new ConeDotPageUnavailableObstruction({ root: info.baseRoot, detail: info.detail });
    }
    throw probeError;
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
  return {
    frontier: progress.frontier.advanced(entry.patch.writer, position),
    ownedReferences,
    entries: progress.entries,
  };
}

function foldedSha(frontier: ConeFrontier, writerId: string): string | null {
  const position = frontier.position(writerId);
  return position === null ? null : position.sha;
}

function requireExactFrontier(lane: string, actual: ConeFrontier, expected: ReadonlyMap<string, string>): void {
  if (!frontierMatchesTips(actual, expected)) {
    throw new ConeRecordError('Current read delta fold did not match the sampled frontier', {
      code: 'E_CONE_REBUILD_FRONTIER',
      context: { lane },
    });
  }
}
