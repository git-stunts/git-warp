import type ObservationAttemptSourcePort from '../../../ports/ObservationAttemptSourcePort.ts';
import type WriteAttemptJournalPort from '../../../ports/WriteAttemptJournalPort.ts';
import type { WriteReceipt } from '../../api/WriteReceipt.ts';
import IndeterminateWriteReceipt from '../../api/IndeterminateWriteReceipt.ts';
import UnpublishedWriteReceipt from '../../api/UnpublishedWriteReceipt.ts';
import UnretainedWriteReceipt from '../../api/UnretainedWriteReceipt.ts';
import WriteAttemptJournalUnavailableError from '../../errors/WriteAttemptJournalUnavailableError.ts';
import WriteOutcomeTooLargeError from '../../errors/WriteOutcomeTooLargeError.ts';
import type { PatchCommitResult } from '../../types/PatchCommitResult.ts';
import ObservationAdmitted from '../custody/ObservationAdmitted.ts';
import type ObservationAttempt from '../custody/ObservationAttempt.ts';
import type ObservationCustodyService from '../custody/ObservationCustodyService.ts';
import ObservationKnownUnpublished from '../custody/ObservationKnownUnpublished.ts';
import ObservationPreparation from '../custody/ObservationPreparation.ts';
import ObservationPrepared from '../custody/ObservationPrepared.ts';
import ObservationPublicationFailed from '../custody/ObservationPublicationFailed.ts';
import ObservationPublicationPermission from '../custody/ObservationPublicationPermission.ts';
import ObservationRefused from '../custody/ObservationRefused.ts';
import ObservationUnretained from '../custody/ObservationUnretained.ts';
import type { default as ConeWriteSettlement, PublishedAttempt } from './ConeWriteSettlement.ts';
import type LoweredConeWrite from './LoweredConeWrite.ts';
import UnpublishedWriteOutcome from './UnpublishedWriteOutcome.ts';
import WriteAttemptRecord from './WriteAttemptRecord.ts';
import type WritePublicationProbe from './WritePublicationProbe.ts';
import { failedWriteCore } from './writeReceiptCore.ts';
import { repairHintsFor } from './WriteRefusalRepairs.ts';

const CONTENDED_STEP_ATTEMPTS = 4;
const STALE_PREDECESSOR = 'stale-predecessor';
const PUBLICATION_UNRESOLVED = 'publication-unresolved';
const NO_DEPENDENCIES = async function* noDependencies(): AsyncGenerator<never> { /* A write claims none. */ };
const CANCELLED = 'attempt-cancelled';
const JOURNAL_UNAVAILABLE = 'attempt-journal-unavailable';
const OUTCOME_TOO_LARGE = 'write-outcome-too-large';
/** Kept for a revocation whose access cause is longer than an outcome may keep, so its receipt and its outcome agree. */
const REVOKED = 'access-revoked';

/** How the one publication went: landed, definitely did not, or cannot be told. */
type PublicationFate =
  | { readonly kind: 'landed'; readonly commit: string; readonly result: PatchCommitResult | null }
  | { readonly kind: 'failed' }
  | { readonly kind: 'uncertain' };

const FAILED: PublicationFate = Object.freeze({ kind: 'failed' });
const UNCERTAIN: PublicationFate = Object.freeze({ kind: 'uncertain' });

/**
 * Carries a lowered write through custody's write protocol (#1051): save, reserve,
 * prepare, arm, publish once, settle. Only a fresh permission reaches the patch
 * journal, and nothing here ever retries an intent. Until the commit is attempted
 * this producer knows nothing published, since it alone would publish.
 */
export default class ConeWritePublisher {
  readonly #graph: string;
  readonly #custody: ObservationCustodyService;
  readonly #journal: WriteAttemptJournalPort;
  readonly #attempts: ObservationAttemptSourcePort;
  readonly #probe: WritePublicationProbe;
  readonly #settlement: ConeWriteSettlement;
  readonly #clock: () => number;

  constructor(fields: {
    readonly graph: string;
    readonly custody: ObservationCustodyService;
    readonly journal: WriteAttemptJournalPort;
    readonly attempts: ObservationAttemptSourcePort;
    readonly probe: WritePublicationProbe;
    readonly settlement: ConeWriteSettlement;
    readonly clock: () => number;
  }) {
    this.#graph = fields.graph;
    this.#custody = fields.custody;
    this.#journal = fields.journal;
    this.#attempts = fields.attempts;
    this.#probe = fields.probe;
    this.#settlement = fields.settlement;
    this.#clock = fields.clock;
    Object.freeze(this);
  }

  async publish(lowered: LoweredConeWrite, revocation: () => Promise<string | null>): Promise<WriteReceipt> {
    const record = new WriteAttemptRecord({
      preparation: new ObservationPreparation(this.#attempts.next(), lowered.bindings),
      admission: lowered.admission,
      races: lowered.races,
      occurrences: lowered.occurrences,
      savedAt: this.#clock(),
    });
    const permission = await this.#permission(record, revocation);
    return permission instanceof ObservationPublicationPermission
      ? await this.#publishPermitted({ lowered, record, permission })
      : permission;
  }

  async #permission(record: WriteAttemptRecord, revocation: () => Promise<string | null>): Promise<ObservationPublicationPermission | UnpublishedWriteReceipt> {
    const unsaved = await this.#unsaved(record);
    if (unsaved !== null) {
      return this.#unpublished(record, unsaved);
    }
    const admitted = await contended(async () => await this.#custody.resume(record.attemptId, record.bindings));
    if (!(admitted instanceof ObservationAdmitted)) {
      return await this.#notPermitted(record, { step: admitted, attempt: null });
    }
    return await this.#armed(record, admitted.attempt, revocation);
  }

  async #armed(record: WriteAttemptRecord, attempt: ObservationAttempt, revocation: () => Promise<string | null>): Promise<ObservationPublicationPermission | UnpublishedWriteReceipt> {
    const reserved = { record, attempt };
    const prepared = await this.#stoppedOnThrow(reserved, async () => await contended(async () => await this.#custody.prepare(attempt, { dependencies: NO_DEPENDENCIES() })));
    if (!(prepared instanceof ObservationPrepared)) {
      return await this.#notPermitted(record, { step: prepared, attempt });
    }
    const revoked = await this.#stoppedOnThrow(reserved, revocation);
    if (revoked !== null) {
      return await this.#revoked(record, attempt, revoked);
    }
    const armed = await contended(async () => await this.#custody.authorizePublication(prepared));
    return armed instanceof ObservationPublicationPermission ? armed : await this.#notPermitted(record, { step: armed, attempt });
  }

  /**
   * A reserved attempt whose step throws is stopped before the call rejects, rather than left
   * charged until a sweep: an access port that throws, or preparation that meets a defect or
   * corruption while it builds support (#1109). A cancel custody cannot confirm keeps the record.
   * The call rejects with the step's own failure, even when stopping fails too.
   */
  async #stoppedOnThrow<T>(reserved: { readonly record: WriteAttemptRecord; readonly attempt: ObservationAttempt }, step: () => Promise<T>): Promise<T> {
    try {
      return await step();
    } catch (error) {
      await this.#stopBeforeRejecting(reserved);
      throw error;
    }
  }

  /**
   * A stop that fails keeps the record, so the sweep finishes the attempt. Its failure is not
   * attached to the step's: that error may be a non-error, or carry its own `cause` already.
   */
  async #stopBeforeRejecting(reserved: { readonly record: WriteAttemptRecord; readonly attempt: ObservationAttempt }): Promise<void> {
    try {
      await this.#stop(reserved.record, reserved.attempt, CANCELLED);
    } catch {
      // The caller sees the step's failure. The record stays for the sweep.
    }
  }

  async #revoked(record: WriteAttemptRecord, attempt: ObservationAttempt, revoked: string): Promise<UnpublishedWriteReceipt> {
    const cause = UnpublishedWriteOutcome.holds(revoked) ? revoked : REVOKED;
    await this.#stop(record, attempt, cause);
    return this.#unpublished(record, cause);
  }

  /** Finalizes an attempt only once it holds no slot. One still charged stays pending, so a sweep can end it. */
  async #stop(record: WriteAttemptRecord, attempt: ObservationAttempt | null, cause: string): Promise<void> {
    const ended = attempt === null || await this.#custody.cancel(attempt) instanceof ObservationKnownUnpublished;
    if (ended) {
      await this.#finished(record, cause);
    }
  }

  /** Keeps the known-unpublished outcome as evidence until retention evicts it (#1074 decision A). */
  async #finished(record: WriteAttemptRecord, cause: string): Promise<void> {
    await this.#settlement.finalize(record, new UnpublishedWriteOutcome(cause));
  }

  /**
   * Nothing is reserved until the record is durable, so an attempt that fails here has no trace
   * to recover. A journal the adapter typed as unavailable (#1109), or a record whose outcome the
   * journal could not keep (#1074 review F-3), gives a receipt with that cause; a defect, a broken
   * invariant or corruption rejects. Null once the record is saved.
   */
  async #unsaved(record: WriteAttemptRecord): Promise<string | null> {
    try {
      await this.#journal.save(record);
      return null;
    } catch (error) {
      if (error instanceof WriteAttemptJournalUnavailableError) {
        return JOURNAL_UNAVAILABLE;
      }
      if (error instanceof WriteOutcomeTooLargeError) {
        return OUTCOME_TOO_LARGE;
      }
      throw error;
    }
  }

  /**
   * No permission was held, so nothing published. A refused or cancelled attempt is
   * finished with. Any other uncertainty keeps its record for the sweep to resolve.
   */
  async #notPermitted(record: WriteAttemptRecord, failure: {
    readonly step: object;
    readonly attempt: ObservationAttempt | null;
  }): Promise<UnpublishedWriteReceipt> {
    const { step, attempt } = failure;
    const cause = refusalCause(step);
    if (step instanceof ObservationKnownUnpublished) {
      await this.#finished(record, cause);
    }
    if (step instanceof ObservationRefused) {
      await this.#stop(record, attempt, cause);
    }
    return this.#unpublished(record, cause);
  }

  async #publishPermitted(run: {
    readonly lowered: LoweredConeWrite;
    readonly record: WriteAttemptRecord;
    readonly permission: ObservationPublicationPermission;
  }): Promise<WriteReceipt> {
    const { lowered, record, permission } = run;
    const fate = await this.#publishOnce(lowered, record);
    if (fate.kind === 'landed') {
      if (fate.result !== null) {
        await lowered.fold.fold(fate.result);
      }
      return await this.#settledLanding({ attempt: permission.attempt, record, commit: fate.commit });
    }
    return fate.kind === 'failed' ? await this.#failed(record, permission) : await this.#indeterminate(record);
  }

  async #settledLanding(published: PublishedAttempt): Promise<WriteReceipt> {
    const receipt = await this.#settlement.settle(published);
    if (receipt instanceof UnretainedWriteReceipt && receipt.attempt !== null) {
      await this.#markReported(published.record, published.commit);
    }
    return receipt;
  }

  async #publishOnce(lowered: LoweredConeWrite, record: WriteAttemptRecord): Promise<PublicationFate> {
    try {
      const result = await lowered.builder.commitWithEvidence(record.attemptId.value);
      return await this.#probe.proves(result.sha, record) ? { kind: 'landed', commit: result.sha, result } : UNCERTAIN;
    } catch {
      return await this.#fateAfterFailure(record);
    }
  }

  /**
   * A failed call proves nothing, and neither does a compare-and-swap error, which the
   * committer also raises for a commit that landed with its acknowledgement lost. Only the chain decides.
   */
  async #fateAfterFailure(record: WriteAttemptRecord): Promise<PublicationFate> {
    try {
      const found = await this.#probe.locate(record);
      if (found.kind === 'own') {
        return { kind: 'landed', commit: found.commit, result: null };
      }
      return found.kind === 'other' ? FAILED : UNCERTAIN;
    } catch {
      return UNCERTAIN;
    }
  }

  /**
   * The attempt ends and keeps its slot. Report unpublished however that records,
   * since it did not publish, unless custody holds another outcome for this attempt.
   */
  async #failed(record: WriteAttemptRecord, permission: ObservationPublicationPermission): Promise<WriteReceipt> {
    try {
      const settled = await this.#custody.settleFailedPublication(permission, failedWriteCore(this.#graph, record, STALE_PREDECESSOR));
      if (settled instanceof ObservationPublicationFailed) {
        await this.#finished(record, STALE_PREDECESSOR);
      }
      return isSettledOtherwise(settled) ? await this.#indeterminate(record) : this.#unpublished(record, STALE_PREDECESSOR);
    } catch {
      // The record stays: the chain still shows this attempt lost, so the next sweep finishes it.
      return this.#unpublished(record, STALE_PREDECESSOR);
    }
  }

  /** The caller now holds this attempt's name, so a sweep must leave its answer for `reconcile`. */
  async #indeterminate(record: WriteAttemptRecord): Promise<IndeterminateWriteReceipt> {
    await this.#markReported(record, null);
    return new IndeterminateWriteReceipt({
      graph: this.#graph, writer: record.premise.writerId, attempt: record.attemptId.value, requirement: PUBLICATION_UNRESOLVED,
    });
  }

  /**
   * Only here does a caller hold the attempt's name. The mark is saved only while the record is
   * still saved, so a record that a concurrent sweep finalized is never saved again. If the mark
   * fails, a sweep may finalize the attempt first; `reconcile` then answers with that outcome.
   */
  async #markReported(record: WriteAttemptRecord, commit: string | null): Promise<void> {
    try {
      await this.#journal.markReported(record.attemptId, commit);
    } catch {
      // The receipt is still true, and the original record still recovers.
    }
  }

  #unpublished(record: WriteAttemptRecord, cause: string): UnpublishedWriteReceipt {
    return new UnpublishedWriteReceipt({ graph: this.#graph, writer: record.premise.writerId, cause, repairHints: repairHintsFor(cause) });
  }
}

function isSettledOtherwise(settled: object): boolean {
  return (settled instanceof ObservationRefused && settled.reason === 'settlement-mismatch')
    || (settled instanceof ObservationUnretained && settled.reason === 'settlement-conflict');
}

/** Repeats a step while it only reports another participant's contention, which is safe: none of these publish. */
async function contended<T extends object>(step: () => Promise<T>): Promise<T> {
  let result = await step();
  for (let attempt = 1; attempt < CONTENDED_STEP_ATTEMPTS && isContention(result); attempt += 1) {
    result = await step();
  }
  return result;
}

function isContention(result: object): boolean {
  return result instanceof ObservationRefused && (result.reason === 'contention' || result.reason === 'construction-contended');
}

function refusalCause(step: object): string {
  if (step instanceof ObservationRefused) {
    return step.reason === 'capacity-full' ? 'retention-capacity-exhausted' : `retention-refused-${step.reason}`;
  }
  return step instanceof ObservationKnownUnpublished ? 'attempt-cancelled' : 'retention-unavailable';
}
