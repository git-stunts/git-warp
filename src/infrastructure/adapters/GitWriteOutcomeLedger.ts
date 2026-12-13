import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import WarpError from '../../domain/errors/WarpError.ts';
import WriteAttemptJournalUnavailableError from '../../domain/errors/WriteAttemptJournalUnavailableError.ts';
import WriteOutcomeTooLargeError from '../../domain/errors/WriteOutcomeTooLargeError.ts';
import FinalizedWriteAttempt, { type FinalWriteOutcome } from '../../domain/services/write/FinalizedWriteAttempt.ts';
import type WriteAttemptRecord from '../../domain/services/write/WriteAttemptRecord.ts';
import type WriteOutcomeRetention from '../../domain/services/write/WriteOutcomeRetention.ts';
import type WriteAttemptRecordCodec from './WriteAttemptRecordCodec.ts';
import type { WriteAttemptOwnerFilter } from '../../ports/WriteAttemptJournalPort.ts';
import WriteOutcomeLedgerEntry from './WriteOutcomeLedgerEntry.ts';
import WriteOutcomeLedgerTree, { type LedgerCounters, type LedgerTreeHistory } from './WriteOutcomeLedgerTree.ts';

/** Finalizations that lose a compare-and-swap to another process before this one gives up; the attempt then stays pending. */
const FINALIZE_ATTEMPTS = 8;

/** The Git surface the ledger uses: blobs, trees and one compare-and-swapped ref. */
export type WriteOutcomeHistory = LedgerTreeHistory & {
  readBlob(oid: string): Promise<Uint8Array>;
  readRef(ref: string): Promise<string | null>;
  compareAndSwapRef(ref: string, newOid: string, expectedOid: string | null): Promise<void>;
};

/** One read revision of the ledger: its ref target and a working copy of its tree. */
type LedgerRevision = { readonly head: string | null; readonly tree: WriteOutcomeLedgerTree };

/**
 * A graph's finalized write outcomes under one ref (#1074 decision A). One compare-and-swap of
 * that ref commits a finalization's sequence, its outcome and every eviction it causes, so an
 * interruption leaves the old ledger or the new one. Reads never write. A revision is named by
 * its tree id, so the last one read is kept and read again only once the ref moves.
 */
export default class GitWriteOutcomeLedger {
  readonly #ref: string;
  readonly #history: WriteOutcomeHistory;
  readonly #records: WriteAttemptRecordCodec;
  readonly #retention: WriteOutcomeRetention;
  #cached: { readonly head: string; readonly tree: WriteOutcomeLedgerTree } | null = null;

  constructor(fields: {
    readonly ref: string;
    readonly history: WriteOutcomeHistory;
    readonly records: WriteAttemptRecordCodec;
    readonly retention: WriteOutcomeRetention;
  }) {
    this.#ref = fields.ref;
    this.#history = fields.history;
    this.#records = fields.records;
    this.#retention = fields.retention;
  }

  async read(attempt: string): Promise<FinalizedWriteAttempt | null> {
    return await this.#outcomeIn(await this.#revision(), attempt);
  }

  /** Assigns the next sequence and evicts the lowest while retention is exceeded, in one swap of the ledger ref. */
  async finalize(record: WriteAttemptRecord, outcome: FinalWriteOutcome): Promise<FinalizedWriteAttempt> {
    for (let tried = 0; tried < FINALIZE_ATTEMPTS; tried += 1) {
      const revision = await this.#revision();
      const known = await this.#outcomeIn(revision, record.attemptId.value);
      if (known !== null) {
        return known;
      }
      const finalized = new FinalizedWriteAttempt({ record, sequence: revision.tree.counters.last + 1, outcome });
      if (await this.#swapped(revision, await this.#next(revision.tree, finalized))) {
        return finalized;
      }
    }
    throw new WriteAttemptJournalUnavailableError('finalize a write attempt', new WarpError(
      `Another process moved ${this.#ref} on each of ${String(FINALIZE_ATTEMPTS)} tries`, 'E_WRITE_OUTCOME_LEDGER_CONTENDED',
    ));
  }

  /** One writer's (or actor predicate's) retained attempts, in finalization order, read from entry names alone. */
  async attemptsOf(owner: WriteAttemptOwnerFilter): Promise<readonly string[]> {
    const entries = (await this.#revision()).tree.entries();
    if (typeof owner === 'string') {
      const writerHex = WriteOutcomeLedgerEntry.writerHexOf(owner);
      return entries.filter((entry) => entry.writerHex === writerHex).map((entry) => entry.attempt);
    }
    return entries
      .filter((entry) => owner(WriteOutcomeLedgerEntry.writerOfHex(entry.writerHex)))
      .map((entry) => entry.attempt);
  }

  async counters(): Promise<LedgerCounters> {
    return (await this.#revision()).tree.counters;
  }

  async #revision(): Promise<LedgerRevision> {
    const head = await this.#history.readRef(this.#ref);
    if (head === null) {
      return { head, tree: WriteOutcomeLedgerTree.empty() };
    }
    if (this.#cached?.head !== head) {
      this.#cached = { head, tree: await WriteOutcomeLedgerTree.read(this.#history, head, this.#ref) };
    }
    return { head, tree: this.#cached.tree.copy() };
  }

  async #outcomeIn(revision: LedgerRevision, attempt: string): Promise<FinalizedWriteAttempt | null> {
    const entry = revision.tree.recordOf(attempt);
    if (entry === null) {
      return null;
    }
    const decoded = this.#records.decode(await this.#history.readBlob(entry.oid));
    if (!(decoded instanceof FinalizedWriteAttempt) || decoded.record.attemptId.value !== attempt || decoded.sequence !== entry.sequence) {
      throw new AdapterValidationError(`The write outcome ledger at ${this.#ref} holds an unreadable outcome for attempt ${attempt}`);
    }
    return decoded;
  }

  /** The next revision's root: the new outcome in, then the lowest sequences out while either bound is exceeded. */
  async #next(tree: WriteOutcomeLedgerTree, finalized: FinalizedWriteAttempt): Promise<string> {
    const bytes = this.#records.encodeFinalized(finalized);
    if (!this.#retention.admits(bytes.length)) {
      throw new WriteOutcomeTooLargeError({ attempt: finalized.record.attemptId.value, bytes: bytes.length, limit: this.#retention.recordBytes });
    }
    tree.add(new WriteOutcomeLedgerEntry({
      sequence: finalized.sequence, attempt: finalized.record.attemptId.value, bytes: bytes.length,
      writerHex: WriteOutcomeLedgerEntry.writerHexOf(finalized.writer), oid: await this.#history.writeBlob(bytes),
    }));
    while (this.#retention.exceededBy(tree.counters) && tree.evictLowest() !== null) {
      // Each pass evicts the lowest finalization sequence.
    }
    const root = await tree.write(this.#history);
    this.#cached = { head: root, tree: tree.copy() };
    return root;
  }

  /** False when another process moved the ledger first; any other failure passes through. */
  async #swapped(revision: LedgerRevision, next: string): Promise<boolean> {
    try {
      await this.#history.compareAndSwapRef(this.#ref, next, revision.head);
      return true;
    } catch (error) {
      if (await this.#history.readRef(this.#ref) !== revision.head) {
        return false;
      }
      throw error;
    }
  }
}
