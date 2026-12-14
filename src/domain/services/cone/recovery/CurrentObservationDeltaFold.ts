import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import type ReferenceAdmissionPolicy from '../../ReferenceAdmissionPolicy.ts';
import requireAddDotOwnership from '../../requireAddDotOwnership.ts';
import ConeBasis from '../ConeBasis.ts';
import ConeFold from '../ConeFold.ts';
import ConeFoldSession from '../ConeFoldSession.ts';
import type ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import ConeOwnedReferenceMark from '../ConeOwnedReferenceMark.ts';
import ConeWriterDivergedObstruction from '../ConeWriterDivergedObstruction.ts';
import ConeWriterPosition from '../ConeWriterPosition.ts';
import type StoredConeBasis from '../StoredConeBasis.ts';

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
  readonly dirty: boolean;
}>;

type DeltaFoldContext = Readonly<{
  readonly lane: string;
  readonly store: ConeRecordStorePort;
  readonly meteredFeed: ConePatchFeedPort;
  readonly admission: ReferenceAdmissionPolicy;
}>;

type DeltaProgress = Readonly<{
  readonly frontier: ConeFrontier;
  readonly ownedReferences: ConeOwnedReferenceMark;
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
    return { basis: start.baseBasis, stored: start.baseStored, dirty: false };
  }
  const session = new ConeFoldSession({
    store: ctx.store,
    root: start.baseBasis.root,
    from: start.baseBasis.frontier,
    source: { feed: ctx.meteredFeed, lane: ctx.lane },
    admission: ctx.admission,
  });
  const progress = await foldWriters(ctx, { session, baseBasis: start.baseBasis, behind });
  if (progress instanceof ConeObstruction) {
    return progress;
  }
  requireExactFrontier(ctx.lane, progress.frontier, tipsBefore);
  const basis = new ConeBasis(await session.commit(), progress.frontier, progress.ownedReferences);
  return { basis, stored: null, dirty: true };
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

async function foldWriters(
  ctx: DeltaFoldContext,
  run: Readonly<{
    readonly session: ConeFoldSession;
    readonly baseBasis: ConeBasis;
    readonly behind: ReadonlyArray<readonly [string, string]>;
  }>,
): Promise<DeltaProgress | ConeObstruction> {
  let progress: DeltaProgress = { frontier: run.baseBasis.frontier, ownedReferences: run.baseBasis.ownedReferences };
  for (const [writerId, tipSha] of run.behind) {
    const next = await foldWriter(ctx, { session: run.session, progress, writerId, tipSha });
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
  return await foldEntries(run.session, run.progress, range.entries);
}

async function foldEntries(
  session: ConeFoldSession,
  start: DeltaProgress,
  entries: readonly PatchEntry[],
): Promise<DeltaProgress | ConeObstruction> {
  let progress = start;
  for (const entry of entries) {
    requireAddDotOwnership(entry.patch);
    const outcome = await ConeFold.fold(session, entry);
    if (outcome instanceof ConeObstruction) {
      return outcome;
    }
    progress = advanceDeltaProgress(session, progress, entry);
  }
  return progress;
}

function advanceDeltaProgress(session: ConeFoldSession, progress: DeltaProgress, entry: PatchEntry): DeltaProgress {
  const position = new ConeWriterPosition(entry.sha, entry.patch.lamport);
  const ownedReferences = session.admission.attachesOwnedReference(entry.patch)
    ? ConeOwnedReferenceMark.HELD
    : progress.ownedReferences;
  return {
    frontier: progress.frontier.advanced(entry.patch.writer, position),
    ownedReferences,
  };
}

function foldedSha(frontier: ConeFrontier, writerId: string): string | null {
  const position = frontier.position(writerId);
  return position === null ? null : position.sha;
}

function writersBehind(frontier: ConeFrontier, tips: ReadonlyMap<string, string>): Array<readonly [string, string]> {
  return [...tips]
    .filter(([writerId, tipSha]) => foldedSha(frontier, writerId) !== tipSha)
    .sort(([left], [right]) => compareStrings(left, right));
}

function requireExactFrontier(lane: string, actual: ConeFrontier, expected: ReadonlyMap<string, string>): void {
  if (!frontierMatchesTips(actual, expected)) {
    throw new ConeRecordError('Current read delta fold did not match the sampled frontier', {
      code: 'E_CONE_REBUILD_FRONTIER',
      context: { lane },
    });
  }
}
