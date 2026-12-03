import { z } from 'zod';
import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import UnsupportedWriteAttemptLayoutError from '../../domain/errors/UnsupportedWriteAttemptLayoutError.ts';
import WarpError from '../../domain/errors/WarpError.ts';
import WriteAttemptJournalUnavailableError from '../../domain/errors/WriteAttemptJournalUnavailableError.ts';
import WriteOutcomeTooLargeError from '../../domain/errors/WriteOutcomeTooLargeError.ts';
import FinalizedWriteAttempt, { type FinalWriteOutcome } from '../../domain/services/write/FinalizedWriteAttempt.ts';
import type WriteAttemptRecord from '../../domain/services/write/WriteAttemptRecord.ts';
import type WriteOutcomeRetention from '../../domain/services/write/WriteOutcomeRetention.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import type WriteAttemptRecordCodec from './WriteAttemptRecordCodec.ts';
import WriteOutcomeLedgerTree, { LedgerEntry, writerHexOf, type LedgerTreeHistory } from './WriteOutcomeLedgerTree.ts';

/** 1: `meta`, `s/` by finalization sequence and `a/` by attempt id. A ledger in any other layout is refused, never rewritten. */
const LEDGER_VERSION = 1;
/** Finalizations that lose a compare-and-swap to another process before this one gives up; the attempt then stays pending. */
const FINALIZE_ATTEMPTS = 8;

const metaSchema = z.object({
  version: z.number().int().nonnegative(),
  last: z.number().int().nonnegative(),
  records: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  evicted: z.number().int().nonnegative(),
});

/** The ledger's counters: the last sequence assigned, what it holds, and what retention evicted. */
type LedgerMeta = Omit<z.infer<typeof metaSchema>, 'version'>;
const EMPTY_META: LedgerMeta = Object.freeze({ last: 0, records: 0, bytes: 0, evicted: 0 });

/** The Git surface the ledger uses: blobs, trees and one compare-and-swapped ref. */
export type WriteOutcomeHistory = LedgerTreeHistory & {
  writeBlob(content: Uint8Array): Promise<string>;
  readBlob(oid: string): Promise<Uint8Array>;
  readRef(ref: string): Promise<string | null>;
  compareAndSwapRef(ref: string, newOid: string, expectedOid: string | null): Promise<void>;
};

/** One read revision of the ledger: its ref target, tree and counters. */
type LedgerRevision = { readonly head: string | null; readonly tree: WriteOutcomeLedgerTree; readonly meta: LedgerMeta };

/**
 * A graph's finalized write outcomes under one ref (#1074 decision A). One compare-and-swap of
 * that ref commits a finalization's sequence, its outcome and every eviction it causes, so an
 * interruption leaves the old ledger or the new one. Reads never write.
 */
export default class GitWriteOutcomeLedger {
  readonly #ref: string;
  readonly #history: WriteOutcomeHistory;
  readonly #codec: CodecPort;
  readonly #records: WriteAttemptRecordCodec;
  readonly #retention: WriteOutcomeRetention;

  constructor(fields: {
    readonly ref: string;
    readonly history: WriteOutcomeHistory;
    readonly codec: CodecPort;
    readonly records: WriteAttemptRecordCodec;
    readonly retention: WriteOutcomeRetention;
  }) {
    this.#ref = fields.ref;
    this.#history = fields.history;
    this.#codec = fields.codec;
    this.#records = fields.records;
    this.#retention = fields.retention;
    Object.freeze(this);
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
      const finalized = new FinalizedWriteAttempt({ record, sequence: revision.meta.last + 1, outcome });
      if (await this.#swapped(revision, await this.#next(revision, finalized))) {
        return finalized;
      }
    }
    throw new WriteAttemptJournalUnavailableError('finalize a write attempt', new WarpError(
      `Another process moved ${this.#ref} on each of ${String(FINALIZE_ATTEMPTS)} tries`, 'E_WRITE_OUTCOME_LEDGER_CONTENDED',
    ));
  }

  /** One writer's retained attempts, in finalization order, read from entry names alone. */
  async attemptsOf(writer: string): Promise<readonly string[]> {
    const writerHex = writerHexOf(writer);
    const { tree } = await this.#revision();
    return (await tree.entries()).filter((entry) => entry.writerHex === writerHex).map((entry) => entry.attempt);
  }

  async counters(): Promise<LedgerMeta> {
    return (await this.#revision()).meta;
  }

  async #revision(): Promise<LedgerRevision> {
    const head = await this.#history.readRef(this.#ref);
    if (head === null) {
      return { head, tree: WriteOutcomeLedgerTree.empty(this.#history), meta: EMPTY_META };
    }
    const { tree, meta } = await WriteOutcomeLedgerTree.read(this.#history, head);
    return { head, tree, meta: this.#meta(await this.#history.readBlob(meta)) };
  }

  #meta(bytes: Uint8Array): LedgerMeta {
    const parsed = metaSchema.safeParse(this.#codec.decode(bytes));
    if (!parsed.success) {
      throw new AdapterValidationError(`The write outcome ledger at ${this.#ref} has unreadable counters`);
    }
    const { version, ...meta } = parsed.data;
    if (version !== LEDGER_VERSION) {
      throw new UnsupportedWriteAttemptLayoutError({ ref: this.#ref, version, writer: null, readable: LEDGER_VERSION });
    }
    return meta;
  }

  async #outcomeIn(revision: LedgerRevision, attempt: string): Promise<FinalizedWriteAttempt | null> {
    const oid = await revision.tree.recordOf(attempt);
    if (oid === null) {
      return null;
    }
    const decoded = this.#records.decode(await this.#history.readBlob(oid));
    if (!(decoded instanceof FinalizedWriteAttempt) || decoded.record.attemptId.value !== attempt) {
      throw new AdapterValidationError(`The write outcome ledger at ${this.#ref} holds an unreadable outcome for attempt ${attempt}`);
    }
    return decoded;
  }

  /** The next revision's top tree: the new outcome in, then the lowest sequences out while either bound is exceeded. */
  async #next(revision: LedgerRevision, finalized: FinalizedWriteAttempt): Promise<string> {
    const bytes = this.#records.encodeFinalized(finalized);
    if (!this.#retention.admits(bytes.length)) {
      throw new WriteOutcomeTooLargeError({ attempt: finalized.record.attemptId.value, bytes: bytes.length, limit: this.#retention.recordBytes });
    }
    const { tree } = revision;
    await tree.add(new LedgerEntry({
      sequence: finalized.sequence, attempt: finalized.record.attemptId.value,
      writerHex: writerHexOf(finalized.writer), oid: await this.#history.writeBlob(bytes),
    }));
    const meta = { ...revision.meta, last: finalized.sequence, records: revision.meta.records + 1, bytes: revision.meta.bytes + bytes.length };
    while (this.#retention.exceededBy(meta)) {
      const evicted = await tree.evictLowest();
      if (evicted === null) {
        break;
      }
      meta.records -= 1;
      meta.bytes -= (await this.#history.readBlob(evicted.oid)).length;
      meta.evicted += 1;
    }
    return await tree.write(await this.#history.writeBlob(this.#codec.encode({ version: LEDGER_VERSION, ...meta })));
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
