import type ObservationAttemptId from '../domain/services/custody/ObservationAttemptId.ts';
import type FinalizedWriteAttempt from '../domain/services/write/FinalizedWriteAttempt.ts';
import type { FinalWriteOutcome } from '../domain/services/write/FinalizedWriteAttempt.ts';
import type WriteAttemptListing from '../domain/services/write/WriteAttemptListing.ts';
import type WriteAttemptRecord from '../domain/services/write/WriteAttemptRecord.ts';
import type WriteJournalUsage from '../domain/services/write/WriteJournalUsage.ts';

/** Matches one exact writer ID or a predicate across writer IDs (e.g. an actor's rotated replicas). */
export type WriteAttemptOwnerFilter = string | ((writerId: string) => boolean);

/**
 * Persisted, clone-local records of a graph's write attempts (#1051). It holds two logical sets
 * (#1074 decision A): pending attempts, which are recovery obligations that retention never
 * evicts, and finalized outcomes, which are bounded evidence ordered by finalization sequence.
 * No read changes either set, a sequence, a count or the order. A saved record survives the end
 * of the process that saved it; power-loss hardening is not part of this contract (#1077).
 */
export default abstract class WriteAttemptJournalPort {
  /**
   * Saves a pending record before returning, so a later process reads it even if this one is killed. A record whose finalized form could exceed the
   * per-record retention limit throws `WriteOutcomeTooLargeError` and saves nothing (#1074 review F-3).
   * A host failure a retry can clear throws `WriteAttemptJournalUnavailableError` (#1109); any other
   * failure passes through and rejects the write.
   */
  abstract save(_record: WriteAttemptRecord): Promise<void>;

  /**
   * Marks a pending record `reported`, with the commit a receipt reported, only while its record is
   * still saved: compare-and-swap on what this call read, so an attempt that another process
   * finalized or removed meanwhile is never saved again. False when nothing was saved.
   */
  abstract markReported(_attemptId: ObservationAttemptId, _commit: string | null): Promise<boolean>;

  /**
   * The pending record of one attempt, or null when none is saved. A saved record that cannot be read
   * throws; one in a layout this build does not read throws `UnsupportedWriteAttemptLayoutError`,
   * naming its ref, its layout and, while it still names one, its writer.
   */
  abstract read(_attemptId: ObservationAttemptId): Promise<WriteAttemptRecord | null>;

  /** The finalized outcome of one attempt, or null when retention holds none. A read changes nothing. */
  abstract readOutcome(_attemptId: ObservationAttemptId): Promise<FinalizedWriteAttempt | null>;

  /**
   * Finalizes an attempt in one atomic update: the next finalization sequence, the outcome, and the
   * eviction of the lowest sequences while retention is exceeded. Only then is the pending record
   * removed, so an interruption leaves the old journal or the new one. An attempt already finalized
   * keeps its first outcome and sequence. `save` admitted the record's largest finalized size, so
   * the per-record limit cannot refuse it here; if it ever does, it throws `WriteOutcomeTooLargeError`
   * and the attempt stays pending.
   */
  abstract finalize(_record: WriteAttemptRecord, _outcome: FinalWriteOutcome): Promise<FinalizedWriteAttempt>;

  /** Forgets a pending record, such as one whose attempt is already finalized; an absent one is ignored. */
  abstract remove(_attemptId: ObservationAttemptId): Promise<void>;

  /**
   * Up to `limit` pending records, from a varying start. A record that cannot be decoded is skipped,
   * not removed. A record in another layout is skipped, returned by its ref in `unsupportedRefs`,
   * and not counted against `limit`; at most `limit` such refs are passed over in one listing.
   */
  abstract list(_limit: number): Promise<WriteAttemptListing>;

  /**
   * One writer's attempts: its readable pending attempts in attempt-id order, then its retained
   * finalized outcomes in finalization order. Records it cannot read are left out.
   */
  abstract attemptsOf(_writer: WriteAttemptOwnerFilter): Promise<readonly string[]>;

  /** Pending and finalized counts, retained bytes, evictions and the last sequence, for diagnostics. */
  abstract usage(): Promise<WriteJournalUsage>;
}
