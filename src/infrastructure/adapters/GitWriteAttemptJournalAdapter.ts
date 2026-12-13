import type ObservationAttemptId from '../../domain/services/custody/ObservationAttemptId.ts';
import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import OperationPolicyExhaustedError from '../../domain/errors/OperationPolicyExhaustedError.ts';
import UnsupportedWriteAttemptLayoutError from '../../domain/errors/UnsupportedWriteAttemptLayoutError.ts';
import WarpError from '../../domain/errors/WarpError.ts';
import WriteAttemptJournalUnavailableError from '../../domain/errors/WriteAttemptJournalUnavailableError.ts';
import WriteOutcomeTooLargeError from '../../domain/errors/WriteOutcomeTooLargeError.ts';
import FinalizedWriteAttempt, { type FinalWriteOutcome } from '../../domain/services/write/FinalizedWriteAttempt.ts';
import WriteAttemptListing from '../../domain/services/write/WriteAttemptListing.ts';
import WriteAttemptRecord from '../../domain/services/write/WriteAttemptRecord.ts';
import WriteJournalUsage from '../../domain/services/write/WriteJournalUsage.ts';
import WriteOutcomeRetention, { WRITE_OUTCOME_BYTES, WRITE_OUTCOME_RECORDS } from '../../domain/services/write/WriteOutcomeRetention.ts';
import { buildWriteAttemptRef, buildWriteAttemptsPrefix, buildWriteOutcomesRef } from '../../domain/utils/WriteAttemptRefLayout.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import type ObservationCustodyCodecPort from '../../ports/ObservationCustodyCodecPort.ts';
import WriteAttemptJournalPort, { type WriteAttemptOwnerFilter } from '../../ports/WriteAttemptJournalPort.ts';
import { MAX_CBOR_DECODE_BYTES } from '../codecs/CborCodec.ts';
import GitWriteOutcomeLedger, { type WriteOutcomeHistory } from './GitWriteOutcomeLedger.ts';
import { isTransientGitFailure } from './GitTransientFailure.ts';
import WriteAttemptRecordCodec, { OtherLayoutRecord, RECORD_VERSION, type DecodedWriteAttempt } from './WriteAttemptRecordCodec.ts';

/**
 * The journal's retention (#1074 decision A): 4,096 finalized outcomes and 256 MiB, each record at
 * most the 5 MiB the journal's codec decodes, so every record it keeps can be read back.
 */
export const WRITE_OUTCOME_RETENTION = new WriteOutcomeRetention({ records: WRITE_OUTCOME_RECORDS, bytes: WRITE_OUTCOME_BYTES, recordBytes: MAX_CBOR_DECODE_BYTES });

/** The Git surface the journal uses: a blob per pending record, held by one ref each, and the outcome ledger's trees. */
export type WriteAttemptHistory = WriteOutcomeHistory & {
  updateRef(ref: string, oid: string): Promise<void>;
  deleteRef(ref: string): Promise<void>;
  readRefTargets(prefix: string): Promise<ReadonlyMap<string, string>>;
};

/**
 * Keeps each pending attempt in a clone-local ref, so the prefix lists exactly what is
 * unfinished, and each finalized outcome in the outcome ledger until retention evicts it
 * (#1074 decision A). Updating the ref is the commit point: a record is saved once `save`
 * returns, and a later process reads it after this one is killed. Git writes the blob as a
 * loose object and the ref as a loose ref; this adapter sets no `core.fsync`, and Git's default
 * hardens packs only, so neither is hardened against power loss (#1077). A listing starts
 * somewhere random, so records that never clear cannot starve the rest of a bounded sweep.
 */
export default class GitWriteAttemptJournalAdapter extends WriteAttemptJournalPort {
  readonly #graph: string;
  readonly #history: WriteAttemptHistory;
  readonly #records: WriteAttemptRecordCodec;
  readonly #ledger: GitWriteOutcomeLedger;
  readonly #retention: WriteOutcomeRetention;

  constructor(fields: {
    readonly graph: string;
    readonly history: WriteAttemptHistory;
    readonly codec: CodecPort;
    readonly custodyCodec: ObservationCustodyCodecPort;
    readonly retention?: WriteOutcomeRetention;
  }) {
    super();
    this.#graph = fields.graph;
    this.#history = fields.history;
    this.#records = new WriteAttemptRecordCodec({ codec: fields.codec, custodyCodec: fields.custodyCodec });
    this.#retention = fields.retention ?? WRITE_OUTCOME_RETENTION;
    this.#ledger = new GitWriteOutcomeLedger({
      ref: buildWriteOutcomesRef(fields.graph), history: fields.history,
      records: this.#records, retention: this.#retention,
    });
  }

  /**
   * A host failure a retry can clear throws `WriteAttemptJournalUnavailableError` with that
   * failure as its cause (#1109): one on the shared list (`isTransientGitFailure`), or the
   * history adapter's retry wrapper around one. Any other failure, a defect in encoding or a
   * retry wrapper around a defect or corruption included, passes through as it is. A record whose
   * finalized form could exceed retention's per-record limit throws `WriteOutcomeTooLargeError`
   * before anything is written (#1074 review F-3).
   */
  override async save(record: WriteAttemptRecord): Promise<void> {
    const bound = this.#records.finalizedBound(record);
    if (!this.#retention.admits(bound)) {
      throw new WriteOutcomeTooLargeError({ attempt: record.attemptId.value, bytes: bound, limit: this.#retention.recordBytes });
    }
    const bytes = this.#records.encodePending(record);
    const oid = await journalCall('write a record', async () => await this.#history.writeBlob(bytes));
    await journalCall('update a record ref', async () => { await this.#history.updateRef(this.#refOf(record.attemptId), oid); });
  }

  override async markReported(attemptId: ObservationAttemptId, commit: string | null): Promise<boolean> {
    const ref = this.#refOf(attemptId);
    const oid = await this.#history.readRef(ref);
    if (oid === null) {
      return false;
    }
    const record = this.#records.decode(await this.#history.readBlob(oid));
    if (!(record instanceof WriteAttemptRecord)) {
      return false;
    }
    return record.reported && record.commit === commit ? true : await this.#swapPending(ref, oid, record.asReported(commit));
  }

  /** False when another process moved or removed the pending ref since `oid` was read; any other failure passes through. */
  async #swapPending(ref: string, oid: string, record: WriteAttemptRecord): Promise<boolean> {
    const marked = await this.#history.writeBlob(this.#records.encodePending(record));
    try {
      await this.#history.compareAndSwapRef(ref, marked, oid);
      return true;
    } catch (error) {
      if (await this.#history.readRef(ref) !== oid) {
        return false;
      }
      throw error;
    }
  }

  override async read(attemptId: ObservationAttemptId): Promise<WriteAttemptRecord | null> {
    const ref = this.#refOf(attemptId);
    const oid = await this.#history.readRef(ref);
    return oid === null ? null : this.#requireRecord(await this.#history.readBlob(oid), ref);
  }

  override async readOutcome(attemptId: ObservationAttemptId): Promise<FinalizedWriteAttempt | null> {
    return await this.#ledger.read(attemptId.value);
  }

  /**
   * The ledger swap is the commit point; the pending ref goes only after it, and a failure to
   * remove it leaves a stale ref that reads answer past and the next sweep removes. A ledger
   * update that keeps losing to other processes throws `WriteAttemptJournalUnavailableError`.
   */
  override async finalize(record: WriteAttemptRecord, outcome: FinalWriteOutcome): Promise<FinalizedWriteAttempt> {
    const finalized = await journalCall('finalize a record', async () => await this.#ledger.finalize(record, outcome));
    try {
      await this.remove(record.attemptId);
    } catch {
      // The outcome is saved. A stale pending ref is answered past, and the next sweep removes it.
    }
    return finalized;
  }

  override async remove(attemptId: ObservationAttemptId): Promise<void> {
    await this.#history.deleteRef(this.#refOf(attemptId));
  }

  /**
   * An other-layout record is reported by its ref and does not count against `limit`. At most
   * `limit` of them are passed over, so one listing reads O(limit) blobs however many a clone holds.
   */
  override async list(limit: number): Promise<WriteAttemptListing> {
    const targets = [...(await this.#history.readRefTargets(buildWriteAttemptsPrefix(this.#graph))).entries()];
    const start = Math.floor(Math.random() * targets.length);
    const records: WriteAttemptRecord[] = [];
    const unsupportedRefs: string[] = [];
    let examined = 0;
    for (const [ref, oid] of [...targets.slice(start), ...targets.slice(0, start)]) {
      if (examined >= limit || unsupportedRefs.length >= limit) {
        break;
      }
      const record = await this.#readRecord(oid);
      examined += record instanceof OtherLayoutRecord ? 0 : 1;
      collect(record, { ref, records, unsupportedRefs });
    }
    return new WriteAttemptListing({ records, unsupportedRefs });
  }

  /** Reads every pending record once, then the ledger's entry names; no outcome blob is read. */
  override async attemptsOf(owner: WriteAttemptOwnerFilter): Promise<readonly string[]> {
    const matches = typeof owner === 'string' ? (writerId: string): boolean => writerId === owner : owner;
    const pending: string[] = [];
    for (const oid of (await this.#history.readRefTargets(buildWriteAttemptsPrefix(this.#graph))).values()) {
      const record = await this.#readRecord(oid);
      if (record instanceof WriteAttemptRecord && matches(record.premise.writerId)) {
        pending.push(record.attemptId.value);
      }
    }
    const finalized = await this.#ledger.attemptsOf(owner);
    const retained = new Set(finalized);
    return [...pending.filter((attempt) => !retained.has(attempt)).sort(), ...finalized];
  }

  override async usage(): Promise<WriteJournalUsage> {
    const pending = (await this.#history.readRefTargets(buildWriteAttemptsPrefix(this.#graph))).size;
    const { last, records, bytes, evicted } = await this.#ledger.counters();
    return new WriteJournalUsage({ pending, finalized: records, finalizedBytes: bytes, evicted, lastSequence: last });
  }

  #refOf(attemptId: ObservationAttemptId): string {
    return buildWriteAttemptRef(this.#graph, attemptId.value);
  }

  /**
   * A record that exists but cannot be read is not an absent one: a caller told null may discard the attempt.
   * One in another layout names its ref, its layout and, if it still names one, its writer.
   */
  #requireRecord(bytes: Uint8Array, ref: string): WriteAttemptRecord {
    const record = this.#records.decode(bytes);
    if (record instanceof OtherLayoutRecord) {
      throw new UnsupportedWriteAttemptLayoutError({ ref, version: record.version, writer: record.writer, readable: RECORD_VERSION });
    }
    if (!(record instanceof WriteAttemptRecord)) {
      throw new AdapterValidationError('A saved write attempt record could not be decoded');
    }
    return record;
  }

  /** For a listing: one unreadable blob must not stop the rest. A finalized record never sits at a pending ref. */
  async #readRecord(oid: string): Promise<DecodedWriteAttempt> {
    try {
      const decoded = this.#records.decode(await this.#history.readBlob(oid));
      return decoded instanceof FinalizedWriteAttempt ? null : decoded;
    } catch {
      return null;
    }
  }
}

/** One host call of a save, its failure classified as `GitConeStoreHost` classifies the cone store's (#1079). */
async function journalCall<T>(operation: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw journalFailure(operation, error);
  }
}

function journalFailure(operation: string, error: unknown): Error {
  if (!(error instanceof Error)) {
    return new WarpError(`The write-attempt journal host threw a non-error value while trying to ${operation}`, 'E_WRITE_ATTEMPT_JOURNAL_HOST_DEFECT');
  }
  return isJournalTransient(error) ? new WriteAttemptJournalUnavailableError(operation, error) : error;
}

/**
 * The shared list, or the history adapter's retry wrapper whose typed cause is on it (#1109
 * decision D1): a held lock on the record ref outlasts the ref update's retries, so it
 * arrives as `OperationPolicyExhaustedError` around `GitRepositoryLockedError`.
 */
function isJournalTransient(error: Error): boolean {
  return isTransientGitFailure(error) || (error instanceof OperationPolicyExhaustedError && isTransientGitFailure(error.cause));
}

/** Sorts one listed blob into the page: a record, an other-layout ref, or nothing. */
function collect(record: DecodedWriteAttempt, into: {
  readonly ref: string;
  readonly records: WriteAttemptRecord[];
  readonly unsupportedRefs: string[];
}): void {
  if (record instanceof OtherLayoutRecord) {
    into.unsupportedRefs.push(into.ref);
  } else if (record instanceof WriteAttemptRecord) {
    into.records.push(record);
  }
}
