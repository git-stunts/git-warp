import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import VersionVector from '../../../crdt/VersionVector.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import PersistenceError from '../../../errors/PersistenceError.ts';
import RecoveryBudgetError from '../../../errors/RecoveryBudgetError.ts';
import EdgeAdd from '../../../types/ops/EdgeAdd.ts';
import NodeAdd from '../../../types/ops/NodeAdd.ts';
import ReferenceAttach from '../../../types/ops/ReferenceAttach.ts';
import type { PatchOp } from '../../../types/ops/unions.ts';
import { EventId } from '../../../utils/EventId.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import ConeDotPage from '../ConeDotPage.ts';
import type ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import ConeRecordKey from '../ConeRecordKey.ts';
import ConeRecoveryObstruction from '../ConeRecoveryObstruction.ts';
import type ConeRoot from '../ConeRoot.ts';
import ConeWriterDivergedObstruction from '../ConeWriterDivergedObstruction.ts';
import type ConeWriterPosition from '../ConeWriterPosition.ts';
import ConeDotPageUnavailableObstruction, {
  E_CONE_DOT_PAGE_UNAVAILABLE,
} from './ConeDotPageUnavailableObstruction.ts';
import { DEFAULT_MAX_BASE_HISTORY_WALK_ENTRIES } from './AcquisitionAndExtensionGuard.ts';
import type ExactDotMembershipWitness from './ExactDotMembershipWitness.ts';
import HistoricalPatchUnavailableObstruction from './HistoricalPatchUnavailableObstruction.ts';

/** Bounded extra dot-page lookahead when an empty-context property-only tip hides higher minted pages (#1484). */
const EMPTY_CONTEXT_DOT_PAGE_LOOKAHEAD = 4;

/** Storage and feed context for O(1) base writer clock inspection (#1484). */
export type BaseClockInspectionContext = Readonly<{
  readonly lane: string;
  readonly store: ConeRecordStorePort;
  readonly meteredFeed: ConePatchFeedPort;
  readonly chargeBaseHistoryWalk?: (count: number) => void;
}>;

/** Target base frontier, folded root, delta entries, and dot witness to inspect (#1484). */
export type BaseClockInspectionInput = Readonly<{
  readonly baseFrontier: ConeFrontier;
  readonly root: ConeRoot;
  readonly entries: readonly PatchEntry[];
  readonly dotMembership: ExactDotMembershipWitness;
  readonly knownClockCounters?: ReadonlyMap<string, number>;
  readonly knownWitnessedLamports?: ReadonlyMap<string, ReadonlySet<number>>;
}>;

/** Inspected base writer clocks, witnessed Lamports, and the exact set of fully-inspected base writers (#1484). */
export type BaseClockInspectionResult = Readonly<{
  readonly clocks: ReadonlyMap<string, number>;
  readonly witnessedLamports: ReadonlyMap<string, ReadonlySet<number>>;
  readonly inspectedWriters: ReadonlySet<string>;
}>;

type BaseWriterInspection = Readonly<{
  readonly clock: number;
  readonly lamports: ReadonlySet<number>;
  readonly exactUpperBound: boolean;
}>;

type ReferencedBaseWriter = Readonly<{
  readonly writer: string;
  readonly position: ConeWriterPosition;
  readonly legacyContextCounters: Set<number>;
  readonly dotContextCounters: Set<number>;
  readonly claimCounters: Set<number>;
}>;

type NeededBaseWriter = Readonly<{
  readonly writer: string;
  readonly position: ConeWriterPosition;
  readonly legacyContextCounters: ReadonlySet<number>;
  readonly dotContextCounters: ReadonlySet<number>;
  readonly claimCounters: ReadonlySet<number>;
  readonly coveredClock: number;
  readonly coveredLamports: ReadonlySet<number>;
}>;

type DotPageSpec = Readonly<{
  readonly set: 'node' | 'edge';
  readonly pageIndex: number;
  readonly key: ConeRecordKey;
}>;

/**
 * Inspects O(1) writer clocks in `baseFrontier` for only the writers referenced by
 * `entries` or `dotMembership.unresolvedClaims` whose self-clock is not already covered
 * by `entries`, reading each writer's tip patch and referenced `ConeDotPage` records (#1484).
 */
export async function inspectReferencedBaseClocks(
  ctx: BaseClockInspectionContext,
  input: BaseClockInspectionInput,
): Promise<BaseClockInspectionResult | ConeObstruction> {
  const targets = collectNeededBaseWriters(input);
  const clocks = new Map<string, number>();
  const witnessedLamports = new Map<string, ReadonlySet<number>>();
  const inspectedWriters = new Set<string>();
  for (const target of targets) {
    const outcome = await inspectOneBaseWriter(ctx, input.root, target);
    if (outcome instanceof ConeObstruction) {
      return outcome;
    }
    recordBaseInspection(target.writer, outcome, { clocks, witnessedLamports, inspectedWriters });
  }
  return Object.freeze({ clocks, witnessedLamports, inspectedWriters });
}

function recordBaseInspection(
  writer: string,
  outcome: BaseWriterInspection,
  acc: Readonly<{
    readonly clocks: Map<string, number>;
    readonly witnessedLamports: Map<string, ReadonlySet<number>>;
    readonly inspectedWriters: Set<string>;
  }>,
): void {
  if (outcome.exactUpperBound) {
    acc.inspectedWriters.add(writer);
  }
  if (outcome.clock > 0) {
    acc.clocks.set(writer, outcome.clock);
  }
  acc.witnessedLamports.set(writer, outcome.lamports);
}

/** Classifies a non-inconsistent `ConeRecoveryObstruction` as `HistoricalPatchUnavailableObstruction`. */
export function classifyRecoveryObstruction(outcome: ConeRecoveryObstruction): ConeObstruction {
  return outcome.reason !== 'inconsistent' ? new HistoricalPatchUnavailableObstruction(outcome) : outcome;
}

function collectNeededBaseWriters(input: BaseClockInspectionInput): readonly NeededBaseWriter[] {
  const refs = collectReferencedBaseCounters(input.baseFrontier, input.entries, input.dotMembership);
  const deltaSelfClocks = collectDeltaSelfClocks(input.entries);
  const deltaLamports = collectDeltaSelfLamports(input.entries);
  const needed: NeededBaseWriter[] = [];
  for (const target of refs.values()) {
    const clock = coveredClock(target.writer, deltaSelfClocks, input.knownClockCounters);
    const lamports = unionNumberSets(deltaLamports.get(target.writer), input.knownWitnessedLamports?.get(target.writer));
    if (needsBaseInspection(target, clock, lamports)) {
      needed.push({ ...target, coveredClock: clock, coveredLamports: lamports });
    }
  }
  return needed.sort((left, right) => compareStrings(left.writer, right.writer));
}

function needsBaseInspection(
  target: ReferencedBaseWriter,
  clock: number,
  coveredLamports: ReadonlySet<number>,
): boolean {
  return hasCounterAbove(target.claimCounters, clock)
    || hasCounterAbove(target.dotContextCounters, clock)
    || hasUncoveredContextCounter(target.legacyContextCounters, clock, coveredLamports);
}

function hasCounterAbove(counters: ReadonlySet<number>, clock: number): boolean {
  for (const counter of counters) {
    if (counter > clock) {
      return true;
    }
  }
  return false;
}

function hasUncoveredContextCounter(
  counters: ReadonlySet<number>,
  clock: number,
  coveredLamports: ReadonlySet<number>,
): boolean {
  for (const counter of counters) {
    if (counter > clock && !coveredLamports.has(counter)) {
      return true;
    }
  }
  return false;
}

function coveredClock(
  writer: string,
  deltaSelfClocks: ReadonlyMap<string, number>,
  knownClockCounters?: ReadonlyMap<string, number>,
): number {
  return Math.max(deltaSelfClocks.get(writer) ?? 0, knownClockCounters?.get(writer) ?? 0);
}

async function inspectOneBaseWriter(
  ctx: BaseClockInspectionContext,
  root: ConeRoot,
  target: NeededBaseWriter,
): Promise<BaseWriterInspection | ConeObstruction> {
  const event = new EventId(target.position.lamport, target.writer, target.position.sha, 0);
  const tipEntry = await ctx.meteredFeed.patchAt(ctx.lane, event);
  if (tipEntry instanceof ConeRecoveryObstruction) {
    return classifyRecoveryObstruction(tipEntry);
  }
  const tipClock = selfClockOfPatch(tipEntry, target.writer);
  const allCounters = unionAllCounters(target);
  const pageClock = await resolveBasePageClock(ctx.store, root, { writer: target.writer, counters: allCounters, tipClock });
  if (pageClock instanceof ConeObstruction) {
    return pageClock;
  }
  const effectiveClock = Math.max(pageClock, target.coveredClock);
  const lamports = new Set<number>([tipEntry.patch.lamport]);
  if (needsBaseHistoryWalk(target, effectiveClock, lamports)) {
    return await walkBaseWriterHistory(ctx, target, { baseClock: effectiveClock, lamports });
  }
  return { clock: pageClock, lamports, exactUpperBound: false };
}

function needsBaseHistoryWalk(
  target: NeededBaseWriter,
  clock: number,
  witnessedLamports: ReadonlySet<number>,
): boolean {
  return hasCounterAbove(target.claimCounters, clock)
    || hasCounterAbove(target.dotContextCounters, clock)
    || hasUnsatisfiedContextCounter(target.legacyContextCounters, clock, {
      witnessedLamports,
      coveredLamports: target.coveredLamports,
    });
}

function hasUnsatisfiedContextCounter(
  counters: ReadonlySet<number>,
  clock: number,
  known: Readonly<{ readonly witnessedLamports: ReadonlySet<number>; readonly coveredLamports: ReadonlySet<number> }>,
): boolean {
  for (const counter of counters) {
    if (counter > clock && !known.witnessedLamports.has(counter) && !known.coveredLamports.has(counter)) {
      return true;
    }
  }
  return false;
}

async function walkBaseWriterHistory(
  ctx: BaseClockInspectionContext,
  target: NeededBaseWriter,
  seed: Readonly<{ readonly baseClock: number; readonly lamports: Set<number> }>,
): Promise<BaseWriterInspection | ConeObstruction> {
  const chargeWalk = ctx.chargeBaseHistoryWalk ?? createLocalWalkBudget();
  let clock = seed.baseClock;
  let stoppedEarly = false;
  const range = await ctx.meteredFeed.patchesAfter(ctx.lane, target.writer, {
    fromSha: null, toSha: target.position.sha,
    onBeforeTraverse: () => { chargeWalk(1); },
    newestFirstUntil: (entry) => {
      seed.lamports.add(entry.patch.lamport);
      clock = Math.max(clock, selfClockOfPatch(entry, target.writer));
      if (!needsBaseHistoryWalk(target, clock, seed.lamports)) {
        stoppedEarly = true;
        return true;
      }
      return false;
    },
  });
  if (range instanceof ConeWriterDivergedObstruction) { return range; }
  for (const entry of range.entries) {
    seed.lamports.add(entry.patch.lamport);
    clock = Math.max(clock, selfClockOfPatch(entry, target.writer));
  }
  return { clock, lamports: seed.lamports, exactUpperBound: !stoppedEarly };
}

function createLocalWalkBudget(): (count: number) => void {
  let traversed = 0;
  return (count: number) => {
    traversed += count;
    if (traversed > DEFAULT_MAX_BASE_HISTORY_WALK_ENTRIES) {
      throw new RecoveryBudgetError(
        { patchDecodes: 0, resurrectionReads: 0, totalPatchReads: 0, baseHistoryWalkEntries: traversed },
        { maxBaseHistoryWalkEntries: DEFAULT_MAX_BASE_HISTORY_WALK_ENTRIES },
      );
    }
  };
}

function unionAllCounters(target: NeededBaseWriter): Set<number> {
  const merged = unionNumberSets(target.legacyContextCounters, target.dotContextCounters);
  for (const value of target.claimCounters) {
    merged.add(value);
  }
  return merged;
}

async function resolveBasePageClock(
  store: ConeRecordStorePort,
  root: ConeRoot,
  state: Readonly<{ readonly writer: string; readonly counters: ReadonlySet<number>; readonly tipClock: number }>,
): Promise<number | ConeDotPageUnavailableObstruction> {
  const { writer, counters, tipClock } = state;
  const pageIndices = uniquePageIndices(counters);
  const pageClock = await readMaxOwnedCounter(store, root, { writer, pageIndices });
  if (pageClock instanceof ConeObstruction) {
    return pageClock;
  }
  if (tipClock === 0 && pageClock < maxNumber(counters)) {
    const lookahead = await readLookaheadCounter(store, root, { writer, afterPage: maxNumber(pageIndices) });
    return lookahead instanceof ConeObstruction ? lookahead : Math.max(pageClock, lookahead);
  }
  return Math.max(tipClock, pageClock);
}

async function readLookaheadCounter(
  store: ConeRecordStorePort,
  root: ConeRoot,
  range: Readonly<{ readonly writer: string; readonly afterPage: number }>,
): Promise<number | ConeDotPageUnavailableObstruction> {
  const pageIndices = new Set<number>();
  for (let offset = 1; offset <= EMPTY_CONTEXT_DOT_PAGE_LOOKAHEAD; offset += 1) {
    pageIndices.add(range.afterPage + offset);
  }
  return await readMaxOwnedCounter(store, root, { writer: range.writer, pageIndices });
}

async function readMaxOwnedCounter(
  store: ConeRecordStorePort,
  root: ConeRoot,
  query: Readonly<{ readonly writer: string; readonly pageIndices: ReadonlySet<number> }>,
): Promise<number | ConeDotPageUnavailableObstruction> {
  const specs = buildDotPageSpecs(query.writer, query.pageIndices);
  const keys = specs.map((spec) => spec.key);
  try {
    const snapshot = await store.readRecords(root, keys);
    return specs.reduce(
      (best, spec) => Math.max(best, maxOwnedCounterOfPage(snapshot.dotPage(spec.set, query.writer, spec.pageIndex))),
      0,
    );
  } catch (error) {
    if ((error instanceof PersistenceError || error instanceof ConeRecordError) && isMissingDotPageError(error)) {
      return new ConeDotPageUnavailableObstruction({ root, detail: error.message });
    }
    throw error;
  }
}

function isMissingDotPageError(error: PersistenceError | ConeRecordError): boolean {
  return (error instanceof PersistenceError && error.code === PersistenceError.E_MISSING_OBJECT)
    || (error instanceof ConeRecordError && error.code === E_CONE_DOT_PAGE_UNAVAILABLE);
}

function uniquePageIndices(counters: ReadonlySet<number>): Set<number> {
  return new Set([...counters].map((counter) => ConeDotPage.pageOf(Math.max(1, counter))));
}

function buildDotPageSpecs(writer: string, pages: ReadonlySet<number>): readonly DotPageSpec[] {
  const specs: DotPageSpec[] = [];
  for (const pageIndex of pages) {
    specs.push({ set: 'node', pageIndex, key: ConeRecordKey.forDotPage('node', writer, pageIndex) });
    specs.push({ set: 'edge', pageIndex, key: ConeRecordKey.forDotPage('edge', writer, pageIndex) });
  }
  return specs;
}

function maxOwnedCounterOfPage(page: ConeDotPage): number {
  let maxCounter = 0;
  for (const [counter, claim] of page.claims) {
    if (claim.owners.size > 0 && counter > maxCounter) {
      maxCounter = counter;
    }
  }
  return maxCounter;
}

function collectReferencedBaseCounters(
  baseFrontier: ConeFrontier,
  entries: readonly PatchEntry[],
  dotMembership: ExactDotMembershipWitness,
): Map<string, ReferencedBaseWriter> {
  const refs = new Map<string, ReferencedBaseWriter>();
  for (const entry of entries) {
    const kind = entry.patch.observedFrontier === undefined ? 'legacy' : 'dot';
    for (const [writer, counter] of VersionVector.from(entry.patch.context).entries()) {
      recordBaseCounter(refs, baseFrontier, { writer, counter, kind });
    }
  }
  for (const claim of dotMembership.unresolvedClaims) {
    recordBaseCounter(refs, baseFrontier, { writer: claim.writer, counter: claim.counter, kind: 'claim' });
  }
  return refs;
}

function recordBaseCounter(
  refs: Map<string, ReferencedBaseWriter>,
  baseFrontier: ConeFrontier,
  item: Readonly<{ readonly writer: string; readonly counter: number; readonly kind: 'legacy' | 'dot' | 'claim' }>,
): void {
  const position = baseFrontier.position(item.writer);
  if (position === null) {
    return;
  }
  const existing = refs.get(item.writer) ?? emptyReferencedBaseWriter(item.writer, position);
  counterBucket(existing, item.kind).add(item.counter);
  refs.set(item.writer, existing);
}

function emptyReferencedBaseWriter(writer: string, position: ConeWriterPosition): ReferencedBaseWriter {
  return {
    writer, position,
    legacyContextCounters: new Set<number>(),
    dotContextCounters: new Set<number>(),
    claimCounters: new Set<number>(),
  };
}

function counterBucket(target: ReferencedBaseWriter, kind: 'legacy' | 'dot' | 'claim'): Set<number> {
  if (kind === 'legacy') {
    return target.legacyContextCounters;
  }
  return kind === 'dot' ? target.dotContextCounters : target.claimCounters;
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

function unionNumberSets(left: ReadonlySet<number> | undefined, right: ReadonlySet<number> | undefined): Set<number> {
  const merged = new Set<number>(left);
  if (right !== undefined) {
    for (const value of right) {
      merged.add(value);
    }
  }
  return merged;
}

function collectDeltaSelfClocks(entries: readonly PatchEntry[]): Map<string, number> {
  const clocks = new Map<string, number>();
  for (const entry of entries) {
    const current = selfClockOfPatch(entry, entry.patch.writer);
    if (current > (clocks.get(entry.patch.writer) ?? 0)) {
      clocks.set(entry.patch.writer, current);
    }
  }
  return clocks;
}

function selfClockOfPatch(entry: PatchEntry, writer: string): number {
  let maxClock = VersionVector.from(entry.patch.context).get(writer) ?? 0;
  for (const op of entry.patch.ops) {
    maxClock = Math.max(maxClock, maxOpMintedCounter(op, writer));
  }
  return maxClock;
}

function maxOpMintedCounter(op: PatchOp, writer: string): number {
  if (op instanceof NodeAdd || op instanceof EdgeAdd) {
    return op.dot.writerId === writer ? op.dot.counter : 0;
  }
  if (op instanceof ReferenceAttach) {
    return op.dots.reduce((best, dot) => (dot.writerId === writer ? Math.max(best, dot.counter) : best), 0);
  }
  return 0;
}

function maxNumber(values: ReadonlySet<number>): number {
  let best = 0;
  for (const value of values) {
    if (value > best) {
      best = value;
    }
  }
  return best;
}
