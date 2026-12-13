import type PatchEntry from '../../../artifacts/PatchEntry.ts';
import VersionVector from '../../../crdt/VersionVector.ts';
import { compareStrings } from '../../../utils/StringComparison.ts';
import type ConeFrontier from '../ConeFrontier.ts';

/** One missing causal dependency observed in a folded patch that `frontier` does not cover. */
export type CausalGap = Readonly<{
  readonly patchSha: string;
  readonly patchWriter: string;
  readonly writer: string;
  readonly requiredTick: number;
  readonly coveredTick: number;
}>;

/** Result of auditing whether a set of folded patches is causally closed under `frontier`. */
export type CausalClosureAudit = Readonly<{
  readonly status: 'closed' | 'torn-causal-gap';
  readonly gaps: readonly CausalGap[];
}>;

/**
 * Checks whether every causal dependency declared in each patch's `context`
 * (VersionVector) or `observedFrontier` is covered by `frontier`'s per-writer
 * Lamport positions. Returns `'torn-causal-gap'` with exact missing writer ticks
 * when a cut straddles causally dependent writes.
 */
export function auditCausalClosure(
  entries: readonly PatchEntry[],
  frontier: ConeFrontier,
): CausalClosureAudit {
  const gaps: CausalGap[] = [];
  for (const entry of entries) {
    collectEntryGaps(entry, frontier, gaps);
  }
  gaps.sort(compareGaps);
  return Object.freeze({
    status: gaps.length === 0 ? 'closed' : 'torn-causal-gap',
    gaps: Object.freeze(gaps),
  });
}

function collectEntryGaps(entry: PatchEntry, frontier: ConeFrontier, gaps: CausalGap[]): void {
  for (const [writer, requiredTick] of requiredTicksOf(entry)) {
    const coveredTick = frontier.position(writer)?.lamport ?? 0;
    if (coveredTick < requiredTick) {
      gaps.push(Object.freeze({
        patchSha: entry.sha,
        patchWriter: entry.patch.writer,
        writer,
        requiredTick,
        coveredTick,
      }));
    }
  }
}

function requiredTicksOf(entry: PatchEntry): Map<string, number> {
  const ticks = new Map<string, number>();
  for (const [writer, counter] of VersionVector.from(entry.patch.context).entries()) {
    recordTick(ticks, writer, counter);
  }
  for (const head of entry.patch.observedFrontier?.heads ?? []) {
    recordTick(ticks, head.writerId, head.lamport);
  }
  return ticks;
}

function recordTick(ticks: Map<string, number>, writer: string, tick: number): void {
  const existing = ticks.get(writer) ?? 0;
  if (tick > existing) {
    ticks.set(writer, tick);
  }
}

function compareGaps(left: CausalGap, right: CausalGap): number {
  return compareStrings(left.patchWriter, right.patchWriter)
    || compareStrings(left.writer, right.writer)
    || (left.requiredTick - right.requiredTick);
}
