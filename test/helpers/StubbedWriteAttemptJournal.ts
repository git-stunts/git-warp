import type ObservationAttemptId from '../../src/domain/services/custody/ObservationAttemptId.ts';
import type FinalizedWriteAttempt from '../../src/domain/services/write/FinalizedWriteAttempt.ts';
import type { FinalWriteOutcome } from '../../src/domain/services/write/FinalizedWriteAttempt.ts';
import type WriteAttemptListing from '../../src/domain/services/write/WriteAttemptListing.ts';
import type WriteAttemptRecord from '../../src/domain/services/write/WriteAttemptRecord.ts';
import type WriteAttemptJournalPort from '../../src/ports/WriteAttemptJournalPort.ts';
import MemoryWriteAttemptJournal from './MemoryWriteAttemptJournal.ts';

/** The journal operations a case may answer itself, each typed as the port declares it. */
export type WriteAttemptJournalStubs = {
  readonly save?: WriteAttemptJournalPort['save'];
  readonly markReported?: WriteAttemptJournalPort['markReported'];
  readonly read?: WriteAttemptJournalPort['read'];
  readonly readOutcome?: WriteAttemptJournalPort['readOutcome'];
  readonly finalize?: WriteAttemptJournalPort['finalize'];
  readonly remove?: WriteAttemptJournalPort['remove'];
  readonly list?: WriteAttemptJournalPort['list'];
};

/**
 * A memory journal whose named operations a case answers itself (#1074 review F-40). Every
 * operation the case does not name keeps the memory journal's behavior, so a test double is a
 * real `WriteAttemptJournalPort` and needs no cast.
 */
export default class StubbedWriteAttemptJournal extends MemoryWriteAttemptJournal {
  readonly #stubs: WriteAttemptJournalStubs;

  constructor(stubs: WriteAttemptJournalStubs) {
    super();
    this.#stubs = stubs;
  }

  override save(record: WriteAttemptRecord): Promise<void> {
    return this.#stubs.save?.(record) ?? super.save(record);
  }

  override markReported(attemptId: ObservationAttemptId, commit: string | null): Promise<boolean> {
    return this.#stubs.markReported?.(attemptId, commit) ?? super.markReported(attemptId, commit);
  }

  override read(attemptId: ObservationAttemptId): Promise<WriteAttemptRecord | null> {
    return this.#stubs.read?.(attemptId) ?? super.read(attemptId);
  }

  override readOutcome(attemptId: ObservationAttemptId): Promise<FinalizedWriteAttempt | null> {
    return this.#stubs.readOutcome?.(attemptId) ?? super.readOutcome(attemptId);
  }

  override finalize(record: WriteAttemptRecord, outcome: FinalWriteOutcome): Promise<FinalizedWriteAttempt> {
    return this.#stubs.finalize?.(record, outcome) ?? super.finalize(record, outcome);
  }

  override remove(attemptId: ObservationAttemptId): Promise<void> {
    return this.#stubs.remove?.(attemptId) ?? super.remove(attemptId);
  }

  override list(limit: number): Promise<WriteAttemptListing> {
    return this.#stubs.list?.(limit) ?? super.list(limit);
  }
}
