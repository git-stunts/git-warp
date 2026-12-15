import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import VersionVector from '../../../crdt/VersionVector.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import EdgeAdd from '../../../types/ops/EdgeAdd.ts';
import NodeAdd from '../../../types/ops/NodeAdd.ts';
import ReferenceAttach from '../../../types/ops/ReferenceAttach.ts';
import type { PatchOp } from '../../../types/ops/unions.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import ConeBasisWitness from '../ConeBasisWitness.ts';
import ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import type ConeRoot from '../ConeRoot.ts';
import {
  type BaseClockInspectionContext,
  type BaseClockInspectionResult,
  inspectReferencedBaseClocks,
} from './BaseClockInspector.ts';
import CausalClosureWitness from './CausalClosureWitness.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from './ConeDotPageUnavailableObstruction.ts';
import ExactDotMembershipWitness from './ExactDotMembershipWitness.ts';

/** Input for incrementally extending a persisted `ConeBasisWitness` over delta patches (#1501). */
export type ConeBasisWitnessExtendArgs = Readonly<{
  readonly entries: readonly PatchEntry[];
  readonly frontier: ConeFrontier;
  readonly root: ConeRoot;
  readonly store: ConeRecordStorePort;
  readonly baseFrontier?: ConeFrontier;
  readonly legacyClockContext?: BaseClockInspectionContext;
}>;

/** Result of extending a `ConeBasisWitness`, pairing the next summary with live witnesses (#1501). */
export type ConeBasisWitnessExtensionResult = Readonly<{
  readonly witness: ConeBasisWitness;
  readonly causalClosure: CausalClosureWitness;
  readonly dotMembership: ExactDotMembershipWitness;
}>;

type CoveredDeltaClocks = Readonly<{
  readonly coveredClocks: ReadonlyMap<string, number>;
  readonly deltaLamports: ReadonlyMap<string, ReadonlySet<number>>;
}>;

/**
 * Projects live causal-closure and exact dot-membership witnesses into a compact
 * persisted `ConeBasisWitness` (`O(writers)` on causally closed histories, #1501).
 */
export function projectBasisWitness(
  causalClosure: CausalClosureWitness,
  dotMembership: ExactDotMembershipWitness,
  frontier: ConeFrontier,
): ConeBasisWitness {
  requireWitnessInstances(causalClosure, dotMembership, frontier);
  requireWitnessedStatuses(causalClosure, dotMembership);
  return new ConeBasisWitness({
    witnessedClockCounters: causalClosure.witnessedClockCounters,
    mintedMaxDots: causalClosure.mintedMaxDots,
    unresolvedDotClaims: dotMembership.unresolvedClaims,
    unsatisfiedDotRequirements: causalClosure.unsatisfiedDotRequirements(),
    unsatisfiedLamportRequirements: causalClosure.unsatisfiedLamportRequirements(frontier),
  });
}

/** Reconstructs an `ExactDotMembershipWitness` in O(1) with zero store reads (#1501). */
export function reconstructExactDotMembership(witness: ConeBasisWitness): ExactDotMembershipWitness {
  requireBasisWitness(witness, 'reconstructExactDotMembership');
  return ExactDotMembershipWitness.fromPersistedClaims(witness.unresolvedDotClaims);
}

/** Reconstructs a `CausalClosureWitness` against `frontier` in O(1) with zero feed reads (#1501). */
export function reconstructCausalClosure(
  witness: ConeBasisWitness,
  frontier: ConeFrontier,
): CausalClosureWitness {
  requireBasisWitness(witness, 'reconstructCausalClosure');
  return CausalClosureWitness.fromPersistedSummary({
    witnessedClockCounters: witness.witnessedClockCounters,
    mintedMaxDots: witness.mintedMaxDots,
    unsatisfiedDotRequirements: witness.unsatisfiedDotRequirements,
    unsatisfiedLamportRequirements: witness.unsatisfiedLamportRequirements,
  }, frontier);
}

/** Input for extending an existing `CausalClosureWitness` with on-demand legacy base watermark inspection (#1501). */
export type ExtendCausalClosureArgs = Readonly<{
  readonly entries: readonly PatchEntry[];
  readonly frontier: ConeFrontier;
  readonly root: ConeRoot;
  readonly baseFrontier?: ConeFrontier;
  readonly legacyClockContext?: BaseClockInspectionContext;
}>;

/**
 * Extends `prevClosure` across delta `args.entries` and `args.frontier`, inspecting
 * base writer Lamports on demand ONLY when `prevClosure` lacks complete `[0..H]` Lamport
 * history (`!prevClosure.hasCompleteLamports`) AND `args.entries` contains a legacy patch
 * (`observedFrontier === undefined`) referencing an uncovered base writer watermark (#1501).
 */
export async function extendCausalClosureWithLegacyBase(
  prevClosure: CausalClosureWitness,
  args: ExtendCausalClosureArgs,
): Promise<CausalClosureWitness | ConeObstruction> {
  const legacyInspection = prevClosure.hasCompleteLamports
    ? null
    : await inspectLegacyBaseWatermarks(prevClosure, args);
  if (legacyInspection instanceof ConeObstruction) { return legacyInspection; }
  return legacyInspection === null
    ? prevClosure.extended(args.entries, args.frontier)
    : prevClosure.extendedWithBaseClocks({
      baseClockCounters: legacyInspection.clocks,
      baseWitnessedLamports: legacyInspection.witnessedLamports,
      entries: args.entries,
      frontier: args.frontier,
    });
}

/**
 * Incrementally extends `prev` across delta `args.entries` at `args.root` and `args.frontier`,
 * performing zero dot-page reads when no unresolved or delta dot claims exist and zero base
 * feed reads unless a legacy patch (`observedFrontier === undefined`) references an uncovered
 * base writer watermark (#1501).
 */
export async function extendBasisWitness(
  prev: ConeBasisWitness,
  args: ConeBasisWitnessExtendArgs,
): Promise<ConeBasisWitnessExtensionResult | ConeObstruction> {
  requireBasisWitness(prev, 'extendBasisWitness');
  const dotMembership = await extendDotMembership(reconstructExactDotMembership(prev), args);
  if (dotMembership instanceof ConeObstruction) { return dotMembership; }
  const prevClosure = reconstructCausalClosure(prev, args.baseFrontier ?? args.frontier);
  const causalClosure = await extendCausalClosureWithLegacyBase(prevClosure, args);
  if (causalClosure instanceof ConeObstruction) { return causalClosure; }
  const witness = projectBasisWitness(causalClosure, dotMembership, args.frontier);
  return Object.freeze({ witness, causalClosure, dotMembership });
}

function requireBasisWitness(witness: ConeBasisWitness, caller: string): void {
  if (!(witness instanceof ConeBasisWitness)) {
    throw new ConeRecordError(`${caller} requires a ConeBasisWitness`, { code: 'E_CONE_RECORD_CORRUPT' });
  }
}

function requireWitnessInstances(
  causalClosure: CausalClosureWitness,
  dotMembership: ExactDotMembershipWitness,
  frontier: ConeFrontier,
): void {
  if (!(causalClosure instanceof CausalClosureWitness)
    || !(dotMembership instanceof ExactDotMembershipWitness)
    || !(frontier instanceof ConeFrontier)) {
    throw new ConeRecordError(
      'projectBasisWitness requires CausalClosureWitness, ExactDotMembershipWitness, and ConeFrontier',
      { code: 'E_CONE_RECORD_CORRUPT' },
    );
  }
}

function requireWitnessedStatuses(
  causalClosure: CausalClosureWitness,
  dotMembership: ExactDotMembershipWitness,
): void {
  if (causalClosure.status === 'unwitnessed' || dotMembership.status === 'unwitnessed') {
    throw new ConeRecordError('Cannot persist an unwitnessed basis summary', { code: 'E_CONE_RECORD_CORRUPT' });
  }
}

async function extendDotMembership(
  predecessor: ExactDotMembershipWitness,
  args: ConeBasisWitnessExtendArgs,
): Promise<ExactDotMembershipWitness | ConeDotPageUnavailableObstruction> {
  try {
    return await predecessor.extended(args.entries, args.store, args.root);
  } catch (error) {
    if (error instanceof ConeRecordError && error.code === E_CONE_DOT_PAGE_UNAVAILABLE) {
      return new ConeDotPageUnavailableObstruction({ root: args.root, detail: error.message });
    }
    throw error;
  }
}

async function inspectLegacyBaseWatermarks(
  prevClosure: CausalClosureWitness,
  args: ExtendCausalClosureArgs,
): Promise<BaseClockInspectionResult | ConeObstruction | null> {
  const { baseFrontier, legacyClockContext } = args;
  if (baseFrontier === undefined || legacyClockContext === undefined) { return null; }
  const legacyEntries = args.entries.filter((entry) => entry.patch.observedFrontier === undefined);
  if (legacyEntries.length === 0) { return null; }
  const deltaClocks = collectDeltaSelfClocks(args.entries);
  const deltaLamports = collectDeltaSelfLamports(args.entries);
  const coveredClocks = mergeMaxCounters(prevClosure.witnessedClockCounters, deltaClocks);
  const coveredLamports = mergeLamportSets(prevClosure.witnessedLamports, deltaLamports);
  if (!hasUncoveredLegacyBaseCounter(legacyEntries, baseFrontier, { coveredClocks, deltaLamports: coveredLamports })) {
    return null;
  }
  return await inspectReferencedBaseClocks(legacyClockContext, {
    baseFrontier,
    root: args.root,
    entries: legacyEntries,
    dotMembership: ExactDotMembershipWitness.fromPersistedClaims([]),
    knownClockCounters: coveredClocks,
    knownWitnessedLamports: coveredLamports,
  });
}

function hasUncoveredLegacyBaseCounter(
  legacyEntries: readonly PatchEntry[],
  baseFrontier: ConeFrontier,
  covered: CoveredDeltaClocks,
): boolean {
  return legacyEntries.some((entry) => entryHasUncoveredLegacyCounter(entry, baseFrontier, covered));
}

function entryHasUncoveredLegacyCounter(
  entry: PatchEntry,
  baseFrontier: ConeFrontier,
  covered: CoveredDeltaClocks,
): boolean {
  for (const [writer, counter] of VersionVector.from(entry.patch.context).entries()) {
    if (isUncoveredLegacyCounter(writer, counter, { baseFrontier, covered })) {
      return true;
    }
  }
  return false;
}

function isUncoveredLegacyCounter(
  writer: string,
  counter: number,
  state: Readonly<{ readonly baseFrontier: ConeFrontier; readonly covered: CoveredDeltaClocks }>,
): boolean {
  if (state.baseFrontier.position(writer) === null) {
    return false;
  }
  const knownClock = state.covered.coveredClocks.get(writer) ?? 0;
  return counter > knownClock && state.covered.deltaLamports.get(writer)?.has(counter) !== true;
}

function collectDeltaSelfClocks(entries: readonly PatchEntry[]): Map<string, number> {
  const clocks = new Map<string, number>();
  for (const entry of entries) {
    const { writer } = entry.patch;
    const current = selfClockOfEntry(entry, writer);
    if (current > (clocks.get(writer) ?? 0)) {
      clocks.set(writer, current);
    }
  }
  return clocks;
}

function selfClockOfEntry(entry: PatchEntry, writer: string): number {
  let maxClock = VersionVector.from(entry.patch.context).get(writer) ?? 0;
  for (const op of entry.patch.ops) {
    maxClock = Math.max(maxClock, opMintedSelfClock(op, writer));
  }
  return maxClock;
}

function opMintedSelfClock(op: PatchOp, writer: string): number {
  if (op instanceof NodeAdd || op instanceof EdgeAdd) {
    return op.dot.writerId === writer ? op.dot.counter : 0;
  }
  if (op instanceof ReferenceAttach) {
    return op.dots.reduce((best, dot) => (dot.writerId === writer ? Math.max(best, dot.counter) : best), 0);
  }
  return 0;
}

function collectDeltaSelfLamports(entries: readonly PatchEntry[]): Map<string, Set<number>> {
  const lamports = new Map<string, Set<number>>();
  for (const entry of entries) {
    const existing = lamports.get(entry.patch.writer);
    if (existing !== undefined) {
      existing.add(entry.patch.lamport);
    } else {
      lamports.set(entry.patch.writer, new Set([entry.patch.lamport]));
    }
  }
  return lamports;
}

function mergeMaxCounters(left: ReadonlyMap<string, number>, right: ReadonlyMap<string, number>): Map<string, number> {
  const merged = new Map<string, number>(left);
  for (const [writer, counter] of right) {
    if (counter > (merged.get(writer) ?? 0)) {
      merged.set(writer, counter);
    }
  }
  return merged;
}

function mergeLamportSets(
  left: ReadonlyMap<string, ReadonlySet<number>>,
  right: ReadonlyMap<string, ReadonlySet<number>>,
): Map<string, Set<number>> {
  const merged = new Map<string, Set<number>>([...left].map(([writer, set]) => [writer, new Set(set)]));
  for (const [writer, set] of right) {
    const existing = merged.get(writer);
    if (existing !== undefined) {
      for (const value of set) { existing.add(value); }
    } else {
      merged.set(writer, new Set(set));
    }
  }
  return merged;
}
