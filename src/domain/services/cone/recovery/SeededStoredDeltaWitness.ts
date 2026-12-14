import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import type ConeRoot from '../ConeRoot.ts';
import type ConeWriterPosition from '../ConeWriterPosition.ts';
import { inspectReferencedBaseClocks } from './BaseClockInspector.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from './ConeDotPageUnavailableObstruction.ts';
import {
  type DeltaFoldContext,
  type DeltaFoldResult,
  type FoldedDelta,
  finalizeWitnessedDelta,
  runDeltaFold,
  writersBehind,
} from './CurrentObservationDeltaFold.ts';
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
  if (dotMembership instanceof ConeObstruction) {
    return dotMembership;
  }
  const inspected = await inspectReferencedBaseClocks(ctx, {
    baseFrontier: seed.uninspectedBaseFrontier, root: folded.basis.root, entries: folded.entries,
    dotMembership, knownClockCounters: seed.witness.causalClosure.witnessedClockCounters,
  });
  if (inspected instanceof ConeObstruction) {
    return inspected;
  }
  const causalClosure = seed.witness.causalClosure.extendedWithBaseClocks({
    baseClockCounters: inspected.clocks, entries: folded.entries, frontier: folded.basis.frontier,
  });
  return await finalizeWitnessedDelta(ctx, {
    predecessorRevision: seed.witness.derivation.revision,
    patchesValidated: seed.witness.derivation.patchesValidated + folded.entries.length,
    folded, tipsBefore, causalClosure, dotMembership,
    uninspectedBaseFrontier: withoutInspectedWriters(seed.uninspectedBaseFrontier, inspected.inspectedWriters),
  });
}

function positionDominates(next: ConeWriterPosition, baseline: ConeWriterPosition): boolean {
  return next.lamport > baseline.lamport || (next.lamport === baseline.lamport && next.sha === baseline.sha);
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
