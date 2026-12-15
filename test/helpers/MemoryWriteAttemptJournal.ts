import WriteAttemptJournalUnavailableError from '../../src/domain/errors/WriteAttemptJournalUnavailableError.ts';
import type ObservationAttemptId from '../../src/domain/services/custody/ObservationAttemptId.ts';
import FinalizedWriteAttempt, { type FinalWriteOutcome } from '../../src/domain/services/write/FinalizedWriteAttempt.ts';
import WriteAttemptListing from '../../src/domain/services/write/WriteAttemptListing.ts';
import type WriteAttemptRecord from '../../src/domain/services/write/WriteAttemptRecord.ts';
import WriteJournalUsage from '../../src/domain/services/write/WriteJournalUsage.ts';
import { WRITE_OUTCOME_RECORDS } from '../../src/domain/services/write/WriteOutcomeRetention.ts';
import WriteAttemptJournalPort, { type WriteAttemptOwnerFilter } from '../../src/ports/WriteAttemptJournalPort.ts';

/**
 * Records kept the way the Git journal keeps them: one pending record per attempt, replaced by a
 * save, and finalized outcomes by sequence, the lowest evicted past the record bound. `failSaves`
 * makes every save and mark reject, as a locked record ref would; `failFinalizes` makes that many next
 * finalizations reject as unavailable, as a ledger update that keeps losing its swap would.
 */
export default class MemoryWriteAttemptJournal extends WriteAttemptJournalPort {
  readonly records = new Map<string, WriteAttemptRecord>();
  readonly finalized = new Map<string, FinalizedWriteAttempt>();
  failSaves = false;
  failFinalizes = 0;
  #last = 0;
  #evicted = 0;

  constructor(records: readonly WriteAttemptRecord[] = []) {
    super();
    for (const record of records) {
      this.records.set(record.attemptId.value, record);
    }
  }

  override save(record: WriteAttemptRecord): Promise<void> {
    if (this.failSaves) {
      return Promise.reject(new Error('the record ref is locked'));
    }
    this.records.set(record.attemptId.value, record);
    return Promise.resolve();
  }

  override markReported(attemptId: ObservationAttemptId, commit: string | null): Promise<boolean> {
    if (this.failSaves) {
      return Promise.reject(new Error('the record ref is locked'));
    }
    const record = this.records.get(attemptId.value);
    if (record === undefined) {
      return Promise.resolve(false);
    }
    this.records.set(attemptId.value, record.asReported(commit));
    return Promise.resolve(true);
  }

  override read(attemptId: ObservationAttemptId): Promise<WriteAttemptRecord | null> {
    return Promise.resolve(this.records.get(attemptId.value) ?? null);
  }

  override readOutcome(attemptId: ObservationAttemptId): Promise<FinalizedWriteAttempt | null> {
    return Promise.resolve(this.finalized.get(attemptId.value) ?? null);
  }

  override finalize(record: WriteAttemptRecord, outcome: FinalWriteOutcome): Promise<FinalizedWriteAttempt> {
    if (this.failFinalizes > 0) {
      this.failFinalizes -= 1;
      return Promise.reject(new WriteAttemptJournalUnavailableError('finalize a record', new Error('the ledger swap kept losing')));
    }
    const known = this.finalized.get(record.attemptId.value);
    if (known !== undefined) {
      return Promise.resolve(known);
    }
    this.#last += 1;
    const finalized = new FinalizedWriteAttempt({ record, sequence: this.#last, outcome });
    this.finalized.set(record.attemptId.value, finalized);
    this.records.delete(record.attemptId.value);
    while (this.finalized.size > WRITE_OUTCOME_RECORDS) {
      const lowest = Math.min(...[...this.finalized.values()].map(({ sequence }) => sequence));
      this.finalized.forEach((entry, attempt) => entry.sequence === lowest && this.finalized.delete(attempt));
      this.#evicted += 1;
    }
    return Promise.resolve(finalized);
  }

  override remove(attemptId: ObservationAttemptId): Promise<void> {
    this.records.delete(attemptId.value);
    return Promise.resolve();
  }

  override list(limit: number): Promise<WriteAttemptListing> {
    return Promise.resolve(new WriteAttemptListing({ records: [...this.records.values()].slice(0, limit), unsupportedRefs: [] }));
  }

  override attemptsOf(owner: WriteAttemptOwnerFilter): Promise<readonly string[]> {
    const matches = typeof owner === 'string' ? (writerId: string): boolean => writerId === owner : owner;
    const pending = [...this.records.values()].filter((record) => matches(record.premise.writerId)).map((record) => record.attemptId.value).sort();
    const finalized = [...this.finalized.values()].filter((entry) => matches(entry.writer)).sort((left, right) => left.sequence - right.sequence);
    return Promise.resolve([...pending, ...finalized.map((entry) => entry.record.attemptId.value)]);
  }

  override usage(): Promise<WriteJournalUsage> {
    return Promise.resolve(new WriteJournalUsage({ pending: this.records.size, finalized: this.finalized.size, finalizedBytes: 0, evicted: this.#evicted, lastSequence: this.#last }));
  }
}
