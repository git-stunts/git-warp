import type { WriteReceipt } from '../domain/api/WriteReceipt.ts';
import type { ContentMetadataInput } from '../domain/api/ContentMetadataInput.ts';
import type { WriteIntentInput } from '../domain/api/IntentSequence.ts';
import type StagedContent from '../domain/api/StagedContent.ts';
import type WarpAccessDenied from '../domain/api/WarpAccessDenied.ts';

/** What an authored handle asks of its Warp. */
export type AuthoredWarpBackend = {
  execute(writer: string, input: WriteIntentInput): Promise<WriteReceipt>;
  reconcile(writer: string, attempt: string): Promise<WriteReceipt | null>;
  attempts(writer: string): Promise<readonly string[] | WarpAccessDenied>;
  stage(writer: string, content: { readonly content: string; readonly metadata: ContentMetadataInput | undefined }): Promise<StagedContent | WarpAccessDenied>;
};

/**
 * A Warp used as one writer. Each call asks the injected access boundary:
 * holding this handle authorizes nothing.
 */
export default class AuthoredWarp {
  readonly actor: string;
  readonly writer: string;
  readonly #backend: AuthoredWarpBackend;

  constructor(writer: string, backend: AuthoredWarpBackend) {
    this.actor = writer;
    this.writer = writer;
    this.#backend = backend;
    Object.freeze(this);
  }

  /**
   * Executes an intent or an atomic intent sequence, publishing at most once. It is never
   * retried for you. An unavailable store while it fixes the basis or reads its records
   * returns an unpublished receipt. At those steps it rejects, having published nothing, when
   * the input is not a valid intent sequence, when the injected access port throws, or when the
   * failure is not an unavailable store. Two of those rejections are classes the package root
   * exports (#1111): `WriteHistoryCorruptError` for corrupt patch history, which must never be
   * retried, and `WriteHistoryUnavailableError` for a failure of the patch feed or the writer's
   * runtime host that a retry can clear. Any other rejection there is a defect, a broken
   * invariant, other corruption or a failure not identified as transient: report it, and do not
   * retry it (`docs/operations/README.md`, "When `execute` rejects"). An unavailable attempt
   * journal or custody support gives an unpublished receipt; any other failure of those steps
   * rejects (#1109).
   * Before those steps, a granted call opens this Warp's write path (cone and custody) if no
   * earlier call has (#1078). If the path cannot open, the call rejects, having published nothing,
   * and that includes an unavailable store. Every granted `execute` or `reconcile` rejects so until
   * an open succeeds, and each one tries the open again. Only the retention store's failure is
   * typed: it rejects with `RetentionStoreOpenError`, which the package root exports too, and code
   * `E_WARP_RETENTION_OPEN`. Its `refusal` is `policy-mismatch` when the graph's saved capacity
   * differs, which no retry clears; otherwise a retry can succeed, and `cause` is the store's
   * failure when it could not answer. A cone store that did not open
   * rejects with that store's own error, passed through and not classified. Nothing was
   * published in either case, so calling again is safe.
   * A process that dies here leaves no receipt. Once the attempt's record is saved, `attempts`
   * lists it, and `reconcile` answers what became of the write (#1074).
   */
  async execute(input: WriteIntentInput): Promise<WriteReceipt> {
    return await this.#backend.execute(this.writer, input);
  }

  /**
   * Asks what became of a write's `attempt`, as many times as you like: asking never changes or
   * consumes the answer (#1074). While the attempt is unresolved the answer is indeterminate or
   * unretained, and naming the attempt; ask again. Once it is final, the same final receipt comes
   * back on every ask, from this or a reopened `Warp`, whether `execute`, an earlier `reconcile` or a
   * sweep finalized it. Retention can evict a final answer, and the ask then answers null, once the
   * later final outcomes of this graph in this clone reach 4,096, or once their records need more
   * than 256 MiB together, whichever comes first. Records reach 5 MiB each, so the byte budget can
   * evict an answer after about 51 later outcomes; the count alone does not tell a caller how long
   * an answer stays. The requirement
   * `publication-walk-exhausted` is the exception: the attempt's predecessor lies more than 4,096 commits
   * behind its writer's tip, this call runs the same bounded probe and returns the same indeterminate
   * answer unless custody already holds the outcome, and nothing resolves such an attempt yet. An
   * unretained answer that names the attempt saves its commit on the record, marked `reported` as
   * `execute` marks it, so a later ask or sweep checks that commit on the writer's chain in a few
   * reads, never trusting the record alone (#1074 review F-25); the mark is saved only while the
   * record is still pending. The save is best-effort: if it fails, the receipt is the same and the
   * record stays unmarked. A sweep may finish the attempt before the caller asks again; it keeps the
   * final outcome it reaches, so a later ask still gives it.
   *
   * Null never means that the write did not publish or that it failed. It means that this call read
   * no record and no retained outcome of the attempt for this writer. Each path to null, and what the
   * caller does (`docs/operations/README.md`, "When `reconcile` returns `null`", gives the same paths
   * as a table). If you cannot tell which path applies, act as for an evicted outcome.
   * - This repository holds no record of the attempt for this writer: its record names another
   *   writer, also when the record is in a layout this build does not read (#1072), or no record of
   *   it was ever saved for this graph in this repository. Whether it published is not known from a
   *   record in this repository: a receipt from another clone can name a write that published there.
   *   Do nothing for this writer here; check that you passed the `attempt` of a receipt that this
   *   writer's `execute` returned for this graph in this repository, and ask in the clone that gave
   *   the receipt.
   * - The access port gives this writer no grant now. The write can have published. The denied call
   *   changes nothing. Ask again after access is restored.
   * - Retention evicted the final outcome: the later final outcomes of this graph in this clone
   *   reached 4,096, or needed more than the 256 MiB byte budget, or someone deleted the attempt or
   *   outcome refs by hand. The write published or not,
   *   and nothing tells the caller which. Treat the outcome as unknown: do not submit the intent again
   *   until a read of the graph shows that its effect is absent. A read shows whether the effect is
   *   present, not which write made it. An absent effect also does not prove that the write did not
   *   publish: a later write can have undone it. Submit again only if the intent is still correct for
   *   what the graph holds now. `Warp` has no read until #1052.
   * - The record is under `refs/warp/<graph>/write-attempts/`, where only pre-release builds of
   *   `main` saved it; this build does not read there. The record stays, and the write can have
   *   published. `docs/topics/sync.md` says how to move the ref; then ask again.
   *
   * It rejects if a store read fails: it reads after an attempt exists, so contract section 7
   * governs it, not the pre-permission rule. It also rejects, with code
   * `E_WRITE_ATTEMPT_LAYOUT_UNSUPPORTED`, when this writer's saved record uses a layout this
   * git-warp does not read; the error names the ref and says what to do. Another writer's such
   * record answers null, unless the record no longer names a readable writer, which refuses every
   * writer. When the record does not rebuild the receipt core custody retained, but names a commit
   * that the writer's chain shows is the attempt's own, a settlement conflict cannot be told apart
   * from an altered record: it answers indeterminate with that commit and no races, each time, and
   * keeps the record. It rejects with code `E_WRITE_CORE_MISMATCH`, keeping the record, when such a
   * record names no commit that the chain verifies: the record is altered or corrupt. Report it. A
   * recovery sweep that meets such a record also warns the logger (#1107). It rejects with code `E_WRITE_OUTCOME_EVIDENCE_MISMATCH` when custody or the
   * writer's chain contradicts a kept final outcome: the outcome ledger entry is altered or corrupt.
   * The write may or may not have published, so treat its outcome as unknown, as for an evicted
   * outcome: do not submit the intent again until a read of the graph shows that its effect is
   * absent. Keep the entry, and report it. Races come from the record alone only when custody holds no settlement;
   * while custody's copy cannot be compared, the answer is indeterminate, with no races, also for a
   * retained final outcome. Its `publication` names the attempt's commit only when the writer's chain
   * shows that commit now. Like `execute`, a granted call rejects while this Warp's write path (cone
   * and custody) cannot open, and the next granted call tries the open again (#1078).
   */
  async reconcile(attempt: string): Promise<WriteReceipt | null> {
    return await this.#backend.reconcile(this.writer, attempt);
  }

  /**
   * This writer's attempts that `reconcile` can answer in this repository: unresolved attempts in
   * attempt-id order, then retained final outcomes in the order they were finalized. Listing never
   * changes an answer, an order or a count. A writer the access port gives no grant gets its denial
   * and learns nothing. Like `reconcile`, a granted call opens this Warp's write path first, which
   * runs one bounded sweep (#1074, #1078).
   */
  async attempts(): Promise<readonly string[] | WarpAccessDenied> {
    return await this.#backend.attempts(this.writer);
  }

  /** Stages text for a later attach intent on this Warp, changing nothing in the graph until then. It stages text only. */
  async stage(content: string, metadata?: ContentMetadataInput): Promise<StagedContent | WarpAccessDenied> {
    return await this.#backend.stage(this.writer, { content, metadata });
  }
}
