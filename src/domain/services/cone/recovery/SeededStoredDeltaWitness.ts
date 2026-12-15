import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import ConeBasis from '../ConeBasis.ts';
import ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import type ConeRoot from '../ConeRoot.ts';
import type ConeWriterDivergedObstruction from '../ConeWriterDivergedObstruction.ts';
import type ConeWriterPosition from '../ConeWriterPosition.ts';
import type StoredConeBasis from '../StoredConeBasis.ts';
import { inspectReferencedBaseClocks } from './BaseClockInspector.ts';
import { E_DERIVATION_CAUSAL_GAP } from './CausalClosureWitness.ts';
import { projectBasisWitness } from './ConeBasisWitnessExtension.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from './ConeDotPageUnavailableObstruction.ts';
import {
  type DeltaFoldContext,
  type DeltaFoldResult,
  type FoldedDelta,
  finalizeWitnessedDelta,
  firstMissingFrontierWriter,
  firstMissingObservedWriter,
  runDeltaFold,
  writersBehind,
} from './CurrentObservationDeltaFold.ts';
import type DerivationSupportAssessment from './DerivationSupportAssessment.ts';
import { E_DERIVATION_DOT_MISSING_EVIDENCE } from './DotMembershipAssessment.ts';
import type ExactDotMembershipWitness from './ExactDotMembershipWitness.ts';
import type WitnessedFrontierDerivation from './WitnessedFrontierDerivation.ts';

/**
 * In-memory witness state tracking any writers from a cold-start `cone/head`
 * base frontier whose base clocks have not yet been inspected on demand (#1484).
 */
export type SeededWitnessState = Readonly<{
  readonly witness: WitnessedFrontierDerivation;
  readonly uninspectedBaseFrontier: ConeFrontier;
}>;

/** Returns a `ConeFrontier` retaining only writers absent from `inspected` (#1484). */
export function withoutInspectedWriters(
  frontier: ConeFrontier,
  inspected: ReadonlySet<string>,
): ConeFrontier {
  const remaining = new Map(frontier.entries().filter(([writerId]) => !inspected.has(writerId)));
  return new ConeFrontier(remaining);
}

/**
 * True iff `candidate` covers every writer in `baseline` at a non-regressing
 * position (strictly higher lamport, or identical lamport and SHA) (#1484).
 */
export function frontierDominatesOrEquals(candidate: ConeFrontier, baseline: ConeFrontier): boolean {
  for (const [writer, pos] of baseline.entries()) {
    const next = candidate.position(writer);
    if (next === null || !positionDominates(next, pos)) {
      return false;
    }
  }
  return true;
}

/**
 * True iff `candidate` covers every writer in `baseline` at a non-regressing
 * position (strictly higher lamport, or identical lamport and SHA) and strictly
 * advances at least one writer or adds at least one new writer (#1484).
 */
export function frontierDominatesAndAdvances(candidate: ConeFrontier, baseline: ConeFrontier): boolean {
  let advanced = candidate.writerCount > baseline.writerCount;
  for (const [writer, pos] of baseline.entries()) {
    const next = candidate.position(writer);
    if (next === null || !positionDominates(next, pos)) {
      return false;
    }
    advanced = advanced || next.sha !== pos.sha;
  }
  return advanced;
}

/** Input for verifying fast-forward ancestry of non-adopted known frontiers against `tipsBefore` (#1484). */
export type KnownFrontierAncestryArgs = Readonly<{
  readonly activeFrontier: ConeFrontier;
  readonly knownFrontiers: readonly (ConeFrontier | undefined)[];
  readonly observedTips?: ReadonlyMap<string, ReadonlySet<string>>;
  readonly tipsBefore: ReadonlyMap<string, string>;
}>;

/** Records every writer SHA observed in `tips` into `target` for cross-attempt monotonicity checks (#1484). */
export function recordObservedTips(target: Map<string, Set<string>>, tips: ReadonlyMap<string, string>): void {
  for (const [writerId, sha] of tips) {
    const seen = target.get(writerId);
    if (seen !== undefined) {
      seen.add(sha);
    } else {
      target.set(writerId, new Set([sha]));
    }
  }
}

/**
 * Verifies that every writer SHA present in both `before` and `after` advanced
 * along its first-parent chain without rollback or force-fork (#1484).
 */
export async function verifyTipAdvanceAncestry(
  ctx: DeltaFoldContext,
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): Promise<ConeWriterDivergedObstruction | null> {
  for (const check of collectTipAdvanceChecks(before, after)) {
    const diverged = await ctx.meteredFeed.verifyAncestry(ctx.lane, check.writerId, {
      fromSha: check.knownSha,
      toSha: check.liveSha,
    });
    if (diverged !== null) {
      return diverged;
    }
  }
  return null;
}

/**
 * Verifies that every writer position in `args.knownFrontiers` not already equal
 * to `tipsBefore` or checked by the active fold (`args.activeFrontier`) is a
 * fast-forward ancestor of `tipsBefore`, failing closed with `ConeWriterDivergedObstruction`
 * on rollback or non-FF force-fork (#1484).
 */
export async function verifyKnownFrontierAncestry(
  ctx: DeltaFoldContext,
  args: KnownFrontierAncestryArgs,
): Promise<ConeWriterDivergedObstruction | null> {
  for (const check of collectUncoveredKnownPositions(args)) {
    const diverged = await ctx.meteredFeed.verifyAncestry(ctx.lane, check.writerId, {
      fromSha: check.knownSha,
      toSha: check.liveSha,
    });
    if (diverged !== null) {
      return diverged;
    }
  }
  return null;
}

/**
 * Extends a cold-start delta-seeded witness across `(seed.witness.frontier, tipsBefore]`,
 * inspecting any newly referenced writers still in `seed.uninspectedBaseFrontier` in O(1)
 * and extending both `ExactDotMembershipWitness` and `CausalClosureWitness` (#1484).
 */
export async function extendSeededStoredDelta(
  ctx: DeltaFoldContext,
  seed: SeededWitnessState,
  tipsBefore: ReadonlyMap<string, string>,
): Promise<DeltaFoldResult | ConeObstruction> {
  const baseBasis = seed.witness.derivation.basis;
  const behind = writersBehind(baseBasis.frontier, tipsBefore);
  const folded = await runDeltaFold(ctx, { baseBasis, behind, tipsBefore });
  if (folded instanceof ConeObstruction) {
    return folded;
  }
  return await attachExtendedDeltaWitnesses(ctx, { seed, folded, tipsBefore });
}

type ExtendedDeltaWitnessArgs = Readonly<{
  readonly seed: SeededWitnessState;
  readonly folded: FoldedDelta;
  readonly tipsBefore: ReadonlyMap<string, string>;
}>;

async function attachExtendedDeltaWitnesses(
  ctx: DeltaFoldContext,
  args: ExtendedDeltaWitnessArgs,
): Promise<DeltaFoldResult | ConeObstruction> {
  const { seed, folded, tipsBefore } = args;
  const dotMembership = await extendDeltaDotMembership(seed.witness.dotMembership, folded.entries, {
    store: ctx.store, root: folded.basis.root,
  });
  if (dotMembership instanceof ConeObstruction) { return dotMembership; }
  const prevClosure = seed.witness.causalClosure;
  const inspected = await inspectReferencedBaseClocks(ctx, {
    baseFrontier: seed.uninspectedBaseFrontier, root: folded.basis.root, entries: folded.entries, dotMembership,
    knownClockCounters: prevClosure.witnessedClockCounters, knownWitnessedLamports: prevClosure.witnessedLamports,
  });
  if (inspected instanceof ConeObstruction) { return inspected; }
  const causalClosure = prevClosure.extendedWithBaseClocks({
    baseClockCounters: inspected.clocks, baseWitnessedLamports: inspected.witnessedLamports,
    entries: folded.entries, frontier: folded.basis.frontier,
  });
  const witness = projectBasisWitness(causalClosure, dotMembership, folded.basis.frontier);
  const witnessedBasis = new ConeBasis(
    folded.basis.root, folded.basis.frontier, folded.basis.ownedReferences, witness,
  );
  return await finalizeWitnessedDelta(ctx, {
    predecessorRevision: seed.witness.derivation.revision,
    patchesValidated: seed.witness.derivation.patchesValidated + folded.entries.length,
    folded: { basis: witnessedBasis, entries: folded.entries }, tipsBefore, causalClosure, dotMembership,
    uninspectedBaseFrontier: withoutInspectedWriters(seed.uninspectedBaseFrontier, inspected.inspectedWriters),
  });
}

/** Selects `workingSeed` unless an already-closed `stored` head strictly advances it (#1484). */
export function selectedWorkingSeed(
  workingSeed: SeededWitnessState | null,
  stored: StoredConeBasis | null,
): SeededWitnessState | null {
  return workingSeed !== null && !shouldAdoptStoredHead(stored, workingSeed) ? workingSeed : null;
}

/** Frontier currently active for delta-fold ancestry checks (#1484). */
export function activeWorldlineFrontier(seed: SeededWitnessState | null, stored: StoredConeBasis | null): ConeFrontier {
  if (seed !== null) {
    return seed.witness.derivation.frontier;
  }
  return stored === null ? ConeFrontier.empty() : stored.basis.frontier;
}

/** True iff `stored` can safely replace `workingSeed` without discarding a proven causal/dot obstruction (#1484). */
export function shouldAdoptStoredHead(stored: StoredConeBasis | null, workingSeed: SeededWitnessState): boolean {
  return stored !== null
    && workingSeed.witness.causalClosure.isClosed
    && workingSeed.witness.dotMembership.status === 'verified'
    && frontierDominatesAndAdvances(stored.basis.frontier, workingSeed.witness.derivation.frontier);
}

/** Retry exhaustion code for a non-certifiable witnessed assessment (#1484). */
export function witnessRetryCode(assessment: DerivationSupportAssessment): string | null {
  if (assessment.causalClosure === 'torn-causal-gap') {
    return E_DERIVATION_CAUSAL_GAP;
  }
  return assessment.dotMembership === 'missing-evidence' ? E_DERIVATION_DOT_MISSING_EVIDENCE : null;
}

/** Sources consulted for worldline writer-deletion and ancestry checks (#1484). */
export type WorldlineCandidateSources = Readonly<{
  readonly workingSeed: SeededWitnessState | null;
  readonly observedWriters: ReadonlySet<string>;
  readonly cachedSeed: SeededWitnessState | null;
  readonly stored: StoredConeBasis | null;
}>;

/** First writer observed or present in candidate worldline frontiers that vanished from `tipsBefore` (#1484). */
export function deletedWorldlineWriter(
  sources: WorldlineCandidateSources,
  tipsBefore: ReadonlyMap<string, string>,
): string | null {
  const fromObserved = firstMissingObservedWriter(sources.observedWriters, tipsBefore);
  if (fromObserved !== null) {
    return fromObserved;
  }
  for (const frontier of candidateFrontiers(sources)) {
    const missing = firstMissingFrontierWriter(frontier, tipsBefore);
    if (missing !== null) {
      return missing;
    }
  }
  return null;
}

/** Known candidate frontiers for worldline ancestry and deletion checks (#1484). */
export function candidateFrontiers(
  sources: Readonly<{
    readonly workingSeed: SeededWitnessState | null;
    readonly cachedSeed: SeededWitnessState | null;
    readonly stored: StoredConeBasis | null;
  }>,
): readonly (ConeFrontier | undefined)[] {
  return [
    sources.workingSeed?.witness.derivation.frontier,
    sources.cachedSeed?.witness.derivation.frontier,
    sources.stored?.basis.frontier,
  ];
}

function positionDominates(next: ConeWriterPosition, baseline: ConeWriterPosition): boolean {
  return next.lamport > baseline.lamport || (next.lamport === baseline.lamport && next.sha === baseline.sha);
}

type AncestryCheck = Readonly<{
  readonly writerId: string;
  readonly knownSha: string;
  readonly liveSha: string;
}>;

function collectUncoveredKnownPositions(args: KnownFrontierAncestryArgs): readonly AncestryCheck[] {
  const checks = new Map<string, AncestryCheck>();
  for (const frontier of args.knownFrontiers) {
    addFrontierAncestryChecks(checks, frontier, args);
  }
  addObservedTipAncestryChecks(checks, args.observedTips, args);
  return [...checks.values()].sort(compareAncestryChecks);
}

function addObservedTipAncestryChecks(
  checks: Map<string, AncestryCheck>,
  observedTips: ReadonlyMap<string, ReadonlySet<string>> | undefined,
  args: KnownFrontierAncestryArgs,
): void {
  if (observedTips === undefined) {
    return;
  }
  for (const [writerId, shas] of observedTips) {
    addWriterShaChecks(checks, { writerId, shas }, args);
  }
}

function addWriterShaChecks(
  checks: Map<string, AncestryCheck>,
  entry: Readonly<{ readonly writerId: string; readonly shas: ReadonlySet<string> }>,
  args: KnownFrontierAncestryArgs,
): void {
  for (const sha of entry.shas) {
    const check = ancestryCheckFor(entry.writerId, sha, args);
    if (check !== null) {
      checks.set(`${entry.writerId}\0${sha}`, check);
    }
  }
}

function collectTipAdvanceChecks(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): readonly AncestryCheck[] {
  const checks: AncestryCheck[] = [];
  for (const [writerId, beforeSha] of before) {
    const afterSha = after.get(writerId);
    if (afterSha !== undefined && afterSha !== beforeSha) {
      checks.push({ writerId, knownSha: beforeSha, liveSha: afterSha });
    }
  }
  return checks.sort(compareAncestryChecks);
}

function addFrontierAncestryChecks(
  checks: Map<string, AncestryCheck>,
  frontier: ConeFrontier | undefined,
  args: KnownFrontierAncestryArgs,
): void {
  if (frontier === undefined) {
    return;
  }
  for (const [writerId, pos] of frontier.entries()) {
    const check = ancestryCheckFor(writerId, pos.sha, args);
    if (check !== null) {
      checks.set(`${writerId}\0${pos.sha}`, check);
    }
  }
}

function ancestryCheckFor(
  writerId: string,
  knownSha: string,
  args: KnownFrontierAncestryArgs,
): AncestryCheck | null {
  const liveSha = args.tipsBefore.get(writerId);
  if (liveSha === undefined || liveSha === knownSha) {
    return null;
  }
  return matchesActivePosition(args.activeFrontier, writerId, knownSha)
    ? null
    : { writerId, knownSha, liveSha };
}

function matchesActivePosition(frontier: ConeFrontier, writerId: string, sha: string): boolean {
  return frontier.position(writerId)?.sha === sha;
}

function compareAncestryChecks(left: AncestryCheck, right: AncestryCheck): number {
  return compareStrings(left.writerId, right.writerId) || compareStrings(left.knownSha, right.knownSha);
}

async function extendDeltaDotMembership(
  predecessor: ExactDotMembershipWitness,
  entries: readonly PatchEntry[],
  target: Readonly<{ readonly store: ConeRecordStorePort; readonly root: ConeRoot }>,
): Promise<ExactDotMembershipWitness | ConeDotPageUnavailableObstruction> {
  try {
    return await predecessor.extended(entries, target.store, target.root);
  } catch (error) {
    if (error instanceof ConeRecordError && error.code === E_CONE_DOT_PAGE_UNAVAILABLE) {
      return new ConeDotPageUnavailableObstruction({ root: target.root, detail: error.message });
    }
    throw error;
  }
}
