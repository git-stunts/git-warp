import type WriteAttemptJournalPort from '../../../ports/WriteAttemptJournalPort.ts';
import type { WriteAttemptOwnerFilter } from '../../../ports/WriteAttemptJournalPort.ts';
import type LoggerPort from '../../../ports/LoggerPort.ts';
import type { WriteReceipt } from '../../api/WriteReceipt.ts';
import IndeterminateWriteReceipt from '../../api/IndeterminateWriteReceipt.ts';
import UnpublishedWriteReceipt from '../../api/UnpublishedWriteReceipt.ts';
import UnretainedWriteReceipt from '../../api/UnretainedWriteReceipt.ts';
import WritePublication from '../../api/WritePublication.ts';
import ObservationAdmitted from '../custody/ObservationAdmitted.ts';
import type ObservationAttempt from '../custody/ObservationAttempt.ts';
import type ObservationCoordinate from '../custody/ObservationCoordinate.ts';
import type ObservationCustodyService from '../custody/ObservationCustodyService.ts';
import type ObservationIndeterminate from '../custody/ObservationIndeterminate.ts';
import ObservationPublicationFailed from '../custody/ObservationPublicationFailed.ts';
import ObservationReconciled from '../custody/ObservationReconciled.ts';
import ObservationRefused, { type ObservationRefusalReason } from '../custody/ObservationRefused.ts';
import ResolvedObservation from '../custody/ResolvedObservation.ts';
import RetainedObservation from '../custody/RetainedObservation.ts';
import ObservationAttemptId from '../custody/ObservationAttemptId.ts';
import type ConeWriteSettlement from './ConeWriteSettlement.ts';
import type { PublishedAttempt } from './ConeWriteSettlement.ts';
import RetainedWriteReceipt from '../../api/RetainedWriteReceipt.ts';
import RetainedWriteCoreMismatchError from '../../errors/RetainedWriteCoreMismatchError.ts';
import WriteOutcomeEvidenceMismatchError from '../../errors/WriteOutcomeEvidenceMismatchError.ts';
import UnsupportedWriteAttemptLayoutError from '../../errors/UnsupportedWriteAttemptLayoutError.ts';
import nullLogger from '../../utils/nullLogger.ts';
import type FinalizedWriteAttempt from './FinalizedWriteAttempt.ts';
import FinalWriteOutcomeVerifier from './FinalWriteOutcomeVerifier.ts';
import RetainedWriteOutcome from './RetainedWriteOutcome.ts';
import { ATTEMPT_CANCELLED, CAPACITY_EXHAUSTED } from './UnpublishedWriteCause.ts';
import UnpublishedWriteOutcome from './UnpublishedWriteOutcome.ts';
import UnretainedWriteOutcome from './UnretainedWriteOutcome.ts';
import WriteAttemptListing from './WriteAttemptListing.ts';
import { repairHintsFor } from './WriteRefusalRepairs.ts';
import { publishedWriteCore } from './writeReceiptCore.ts';
import type WriteAttemptRecord from './WriteAttemptRecord.ts';
import { PUBLICATION_PROBE_READS, type default as WritePublicationProbe } from './WritePublicationProbe.ts';
import WriteReadBudget from './WriteReadBudget.ts';
import WriteSweepReport from './WriteSweepReport.ts';

/** How old an unarmed attempt must be before a sweep assumes its owner is gone. A live owner that loses this race only refuses. */
export const UNARMED_ATTEMPT_GRACE_MS = 60 * 60 * 1000;
/**
 * Records one sweep looks at, so a Warp's first granted operation stays bounded after many
 * crashes. A Warp sweeps once in its life; later Warps see the rest.
 */
export const SWEEP_LIMIT = 64;
/** Commits one sweep's probes may read: four probes that each find a predecessor out of reach (#1075). */
export const SWEEP_READ_BUDGET = 4 * PUBLICATION_PROBE_READS;
const ATTEMPT_UNOWNED_YET = 'attempt-in-progress';
const PUBLICATION_UNRESOLVED = 'publication-unresolved';
const PUBLICATION_OUT_OF_REACH = 'publication-walk-exhausted';
const RECOVERY_UNAVAILABLE = 'retention-unavailable';
const STALE_PREDECESSOR = 'stale-predecessor';
const CANCELLED = ATTEMPT_CANCELLED;
const RETENTION_EXHAUSTED = CAPACITY_EXHAUSTED;
/** It was cancelled, or never held a slot: either way it cannot have published. Anything else may clear, so its record stays. */
const FINISHED_REFUSALS: ReadonlySet<ObservationRefusalReason> = new Set<ObservationRefusalReason>(['cancelled', 'capacity-full']);

/** What a recovery is built from, kept so a sweep can build its budgeted twin. */
type ConeWriteRecoveryFields = ConstructorParameters<typeof ConeWriteRecovery>[0];

/**
 * Resolves write attempts a process left unfinished (#1051), from what can prove
 * their fate: the ledger and the writer's chain. Nothing here publishes or retries
 * an intent. An armed attempt stays charged, and with no finding stays unresolved until
 * its writer's next patch shows the attempt can no longer land.
 */
export default class ConeWriteRecovery {
  readonly #fields: ConeWriteRecoveryFields;
  readonly #graph: string;
  readonly #custody: ObservationCustodyService;
  readonly #journal: WriteAttemptJournalPort;
  readonly #probe: WritePublicationProbe;
  readonly #settlement: ConeWriteSettlement;
  readonly #clock: () => number;
  readonly #sweepLimit: number;
  readonly #verifier: FinalWriteOutcomeVerifier;
  readonly #report: WriteSweepReport;

  /** `sweepLimit` replaces {@link SWEEP_LIMIT} only where a test composes a smaller page (#1341). */
  constructor(fields: {
    readonly graph: string;
    readonly custody: ObservationCustodyService;
    readonly journal: WriteAttemptJournalPort;
    readonly probe: WritePublicationProbe;
    readonly settlement: ConeWriteSettlement;
    readonly clock: () => number;
    readonly sweepLimit?: number | undefined;
    readonly logger?: LoggerPort;
  }) {
    this.#fields = fields;
    this.#graph = fields.graph;
    this.#custody = fields.custody;
    this.#journal = fields.journal;
    this.#probe = fields.probe;
    this.#settlement = fields.settlement;
    this.#clock = fields.clock;
    this.#sweepLimit = fields.sweepLimit ?? SWEEP_LIMIT;
    this.#verifier = new FinalWriteOutcomeVerifier({ graph: fields.graph, custody: fields.custody, probe: fields.probe });
    this.#report = new WriteSweepReport({ graph: fields.graph, logger: fields.logger ?? nullLogger });
    Object.freeze(this);
  }

  /**
   * Resolves what it can of a bounded page of pending attempts: a reported one that names no
   * commit waits for its owner's `reconcile`, since it is out of a probe's reach or its
   * publication is unresolved; a reported one that names its commit is checked on the chain
   * and finished, since the ledger keeps whatever final answer it reaches.
   * A failure on one record, or the listing, only leaves work for a later sweep. So does
   * a spent read budget: a sweep stops once it could not afford another full probe. It is
   * graph-wide housekeeping run under whichever writer's operation was granted first: it
   * abandons only unarmed attempts older than the grace period, and none whose predecessor
   * is out of a probe's reach (#1075, #1078). The logger hears once of the refs it cannot
   * read and of the records custody contradicts, since no later sweep clears either (#1107).
   */
  async sweep(): Promise<void> {
    const { records, unsupportedRefs } = await this.#listed();
    this.#report.unsupported(unsupportedRefs);
    this.#report.mismatched(await this.#sweptPage(records));
  }

  /** Sweeps the page within one read budget, and returns the refusal of each record custody contradicts. */
  async #sweptPage(records: readonly WriteAttemptRecord[]): Promise<readonly RetainedWriteCoreMismatchError[]> {
    const budget = new WriteReadBudget(SWEEP_READ_BUDGET);
    const sweeping = new ConeWriteRecovery({ ...this.#fields, probe: this.#probe.within(budget) });
    const mismatches: RetainedWriteCoreMismatchError[] = [];
    for (const record of records) {
      if (!budget.affords(PUBLICATION_PROBE_READS)) {
        break;
      }
      const mismatch = await sweeping.#swept(record);
      if (mismatch !== null) {
        mismatches.push(mismatch);
      }
    }
    return mismatches;
  }

  async #listed(): Promise<WriteAttemptListing> {
    try {
      return await this.#journal.list(this.#sweepLimit);
    } catch {
      return WriteAttemptListing.empty();
    }
  }

  /** Returns the refusal of a record that custody's retained core contradicts, for the sweep to report (#1107). */
  async #swept(record: WriteAttemptRecord): Promise<RetainedWriteCoreMismatchError | null> {
    try {
      await this.#finished(record);
      return null;
    } catch (error) {
      // Everything unresolved is still saved, and the next Warp to compose custody tries again.
      return error instanceof RetainedWriteCoreMismatchError ? error : null;
    }
  }

  /**
   * A pending record whose attempt is already finalized only outlived an interrupted finalization,
   * so it goes, but only once the evidence establishes that outcome: an altered ledger entry must
   * not discard the record a later ask recovers from (#1074 review F-26). A reported record is left
   * to its owner's `reconcile`, unless it names a commit: then its answer is kept in the ledger
   * either way, and a final answer whose finalization failed has no other way to be kept (review F-27).
   */
  async #finished(record: WriteAttemptRecord): Promise<void> {
    const finalized = await this.#journal.readOutcome(record.attemptId);
    if (finalized !== null) {
      await this.#forgetEstablished(finalized);
    } else if (!record.reported || record.commit !== null) {
      await this.#recover(record);
    }
  }

  async #forgetEstablished(finalized: FinalizedWriteAttempt): Promise<void> {
    if (!(await this.#answered(finalized) instanceof IndeterminateWriteReceipt)) {
      await this.#journal.remove(finalized.record.attemptId);
    }
  }

  /**
   * The current receipt of one writer's attempt, or null if it has no record: never this writer's, or its finalized
   * outcome was evicted by later finalizations. A finalized outcome answers the same each time; no read consumes it.
   * Ownership is checked before any refusal, so another writer's record in an unreadable layout also answers null.
   * A record that names no writer this build can read cannot be proved foreign, so it refuses every writer.
   */
  async reconcile(owner: WriteAttemptOwnerFilter, attemptText: string): Promise<WriteReceipt | null> {
    const matches = toOwnerMatcher(owner);
    const attemptId = new ObservationAttemptId(attemptText);
    const finalized = await this.#journal.readOutcome(attemptId);
    if (finalized !== null) {
      return await this.#finalAnswer(matches, finalized);
    }
    const record = await this.#ownRecord(matches, attemptId);
    return record === null ? await this.#finalizedMeanwhile(matches, attemptId) : await this.#pendingAnswer(record);
  }

  /**
   * A finalization swaps the ledger first and removes the pending record after, so a record gone
   * since the ledger read may have been finalized in between: the ledger is read again before null.
   */
  async #finalizedMeanwhile(matches: (writerId: string) => boolean, attemptId: ObservationAttemptId): Promise<WriteReceipt | null> {
    const finalized = await this.#journal.readOutcome(attemptId);
    return finalized === null ? null : await this.#finalAnswer(matches, finalized);
  }

  async #finalAnswer(matches: (writerId: string) => boolean, finalized: FinalizedWriteAttempt): Promise<WriteReceipt | null> {
    return matches(finalized.writer) ? await this.#answered(finalized) : null;
  }

  async #pendingAnswer(record: WriteAttemptRecord): Promise<WriteReceipt> {
    const receipt = await this.#recover(record);
    if (receipt instanceof UnretainedWriteReceipt && receipt.attempt !== null) {
      await this.#keepCommit(record, receipt.publication.toString());
    }
    return receipt;
  }

  /**
   * One writer's attempts that `reconcile` can answer: pending ones in attempt-id order, then retained
   * finalized ones in finalization order. Listing changes nothing, so it never ages an outcome.
   */
  async attempts(owner: WriteAttemptOwnerFilter): Promise<readonly string[]> {
    return await this.#journal.attemptsOf(owner);
  }

  /**
   * The receipt of a finalized outcome, rebuilt from its record only once the evidence establishes it (#1074
   * review F-11): custody holds the record's exact core at the attempt's own Coordinate and commit, or custody
   * and the chain show why the write was not retained or not published. While that evidence cannot be read,
   * the answer is indeterminate; evidence that contradicts the outcome rejects.
   */
  async #answered({ record, outcome }: FinalizedWriteAttempt): Promise<WriteReceipt> {
    if (outcome instanceof UnpublishedWriteOutcome) {
      return (await this.#verifier.unpublished(record, outcome)).established ? this.#unpublished(record, outcome.cause) : this.#indeterminate(record, RECOVERY_UNAVAILABLE);
    }
    if (outcome instanceof UnretainedWriteOutcome) {
      const evidence = await this.#verifier.unretained(record, outcome);
      return evidence.established
        ? this.#settlement.unretained({ record, commit: outcome.commit }, { retention: outcome.retention, attempt: null })
        : this.#indeterminate(record, RECOVERY_UNAVAILABLE, evidence.commit);
    }
    return await this.#answeredRetained(record, outcome);
  }

  /** A retained outcome holds only at the attempt's own Coordinate, and only for the commit custody retained. */
  async #answeredRetained(record: WriteAttemptRecord, outcome: RetainedWriteOutcome): Promise<WriteReceipt> {
    if (outcome.coordinate.attemptId.value !== record.attemptId.value) {
      throw new WriteOutcomeEvidenceMismatchError(record.attemptId.value, 'attempt');
    }
    const retained = await this.#keptRetainedAt(record, outcome.coordinate);
    if (retained instanceof RetainedWriteReceipt && retained.publication.toString() !== outcome.commit) {
      throw new WriteOutcomeEvidenceMismatchError(record.attemptId.value, 'commit');
    }
    return retained ?? await this.#settlementUnknown(record);
  }

  /** What custody holds for a kept retained outcome. No settlement conflict is kept as retained, so a core the record does not rebuild rejects. */
  async #keptRetainedAt(record: WriteAttemptRecord, coordinate: ObservationCoordinate): Promise<RetainedWriteReceipt | IndeterminateWriteReceipt | null> {
    const retained = await this.#retainedAt(record, coordinate);
    if (retained instanceof RetainedWriteCoreMismatchError) {
      throw retained;
    }
    return retained;
  }

  /**
   * An unretained answer tells its caller to ask again, so its record keeps the commit, marked
   * reported as `execute` marks it: a later ask checks that commit on the chain in a few reads,
   * however far the chain has moved, and settles with it only once the chain shows it (review F-25).
   * The mark is saved only while the record is: one that a concurrent sweep finalized stays finalized.
   */
  async #keepCommit(record: WriteAttemptRecord, commit: string): Promise<void> {
    if (record.reported && record.commit === commit) {
      return;
    }
    try {
      await this.#journal.markReported(record.attemptId, commit);
    } catch {
      // The receipt is still true, and the chain still proves the commit to a later ask.
    }
  }

  async #ownRecord(matches: (writerId: string) => boolean, attemptId: ObservationAttemptId): Promise<WriteAttemptRecord | null> {
    try {
      return ownedBy(await this.#journal.read(attemptId), matches);
    } catch (error) {
      if (error instanceof UnsupportedWriteAttemptLayoutError && error.writer !== null && !matches(error.writer)) {
        return null;
      }
      throw error;
    }
  }

  async #recover(record: WriteAttemptRecord): Promise<WriteReceipt> {
    const admitted = await this.#custody.resume(record.attemptId, record.bindings);
    if (admitted instanceof ObservationAdmitted) {
      return await this.#recoverAdmitted(record, admitted);
    }
    return admitted instanceof ObservationRefused && FINISHED_REFUSALS.has(admitted.reason)
      ? await this.#finishedUnpublished(record, admitted.reason === 'cancelled' ? CANCELLED : RETENTION_EXHAUSTED)
      : await this.#settlementUnknown(record);
  }

  async #recoverAdmitted(record: WriteAttemptRecord, admitted: ObservationAdmitted): Promise<WriteReceipt> {
    const { attempt, phase } = admitted;
    if (phase === 'reserved' || phase === 'prepared') {
      return await this.#recoverUnarmed(record, attempt);
    }
    return await this.#fromLedger(record, attempt, await this.#custody.recoverCoordinate(attempt.identity));
  }

  /**
   * The record's races may stand alone only when custody positively holds no settlement. Any
   * other doubt keeps the record for an ask that can compare it with custody's copy.
   */
  async #fromLedger(
    record: WriteAttemptRecord,
    attempt: ObservationAttempt,
    recovered: RetainedObservation | ObservationPublicationFailed | ObservationRefused | ObservationIndeterminate,
  ): Promise<WriteReceipt> {
    if (recovered instanceof ObservationPublicationFailed) {
      return await this.#finishedUnpublished(record, STALE_PREDECESSOR);
    }
    if (recovered instanceof RetainedObservation) {
      return await this.#fromCustody(record, recovered.coordinate);
    }
    return recovered instanceof ObservationRefused && recovered.reason === 'not-settled'
      ? await this.#fromChain(record, attempt)
      : await this.#settlementUnknown(record);
  }

  /**
   * The ledger says nothing armed it, so it never published, unless the ledger lost that
   * fact: a record or chain naming a commit outranks it. A chain that moved further than a
   * probe reads cannot rule that commit out, so the attempt is kept as out of reach and is
   * never abandoned (#1075). Otherwise only its age says whether its owner might still try.
   */
  async #recoverUnarmed(record: WriteAttemptRecord, attempt: ObservationAttempt): Promise<WriteReceipt> {
    if (record.commit !== null) {
      return await this.#settlementUnknown(record);
    }
    const found = await this.#probe.locate(record);
    if (found.kind === 'exhausted') {
      return await this.#outOfReach(record);
    }
    return found.kind === 'own' ? this.#indeterminate(record, RECOVERY_UNAVAILABLE, found.commit) : await this.#abandonedOnceStale(record, attempt);
  }

  /** The chain shows no commit of this attempt, so an attempt older than its grace is abandoned. */
  async #abandonedOnceStale(record: WriteAttemptRecord, attempt: ObservationAttempt): Promise<WriteReceipt> {
    if (this.#clock() - record.savedAt < UNARMED_ATTEMPT_GRACE_MS) {
      return this.#indeterminate(record, ATTEMPT_UNOWNED_YET);
    }
    const abandoned = await this.#custody.abandon(attempt.identity);
    return abandoned instanceof ObservationReconciled
      ? await this.#finishedUnpublished(record, CANCELLED)
      : this.#indeterminate(record, RECOVERY_UNAVAILABLE);
  }

  /**
   * Custody settled a publication, and that outranks whatever the chain says now. The record must
   * rebuild exactly the core custody retained, or the receipt would contradict its own Coordinate.
   */
  async #fromCustody(record: WriteAttemptRecord, coordinate: ObservationCoordinate): Promise<WriteReceipt> {
    const retained = await this.#retainedAt(record, coordinate);
    if (retained instanceof RetainedWriteCoreMismatchError) {
      return await this.#unrebuilt(record, retained);
    }
    if (!(retained instanceof RetainedWriteReceipt)) {
      return retained ?? await this.#settlementUnknown(record);
    }
    await this.#settlement.finalize(record, new RetainedWriteOutcome({ commit: retained.publication.toString(), coordinate }));
    return retained;
  }

  /**
   * Custody retained a core this pending record does not rebuild. A record that names a commit the
   * writer's chain shows is this attempt's own may have met a settlement conflict, which no evidence
   * can tell apart from an altered record: every ask answers indeterminate with that commit and no
   * races, and the record stays (#1074 review F-27(1), F-45). Any other such record rejects.
   */
  async #unrebuilt(record: WriteAttemptRecord, mismatch: RetainedWriteCoreMismatchError): Promise<IndeterminateWriteReceipt> {
    if (record.commit !== null && await this.#probe.published(record.commit, record) === 'established') {
      return this.#indeterminate(record, RECOVERY_UNAVAILABLE, record.commit);
    }
    throw mismatch;
  }

  /**
   * The retained receipt custody holds at `coordinate`, or null while custody cannot show it. A retained
   * core the record does not rebuild is the mismatch it returns: the record is altered or corrupt, unless
   * its caller has evidence of a settlement conflict.
   */
  async #retainedAt(
    record: WriteAttemptRecord,
    coordinate: ObservationCoordinate,
  ): Promise<RetainedWriteReceipt | IndeterminateWriteReceipt | RetainedWriteCoreMismatchError | null> {
    const resolved = await this.#custody.resolve(coordinate);
    if (!(resolved instanceof ResolvedObservation)) {
      return null;
    }
    const commit = resolved.record.publication?.commit;
    if (commit === undefined) {
      return this.#indeterminate(record, RECOVERY_UNAVAILABLE);
    }
    if (!this.#custody.holdsCore(resolved, publishedWriteCore(this.#graph, record, commit))) {
      return new RetainedWriteCoreMismatchError(record.attemptId.value);
    }
    return this.#settlement.retained({ record, commit }, coordinate);
  }

  async #fromChain(record: WriteAttemptRecord, attempt: ObservationAttempt): Promise<WriteReceipt> {
    if (record.commit !== null) {
      return await this.#fromRecordCommit(record, attempt, record.commit);
    }
    const found = await this.#probe.locate(record);
    if (found.kind === 'other') {
      return await this.#finishedUnpublished(record, STALE_PREDECESSOR, found.commit);
    }
    if (found.kind === 'exhausted') {
      return await this.#outOfReach(record);
    }
    return found.kind === 'none'
      ? this.#indeterminate(record, PUBLICATION_UNRESOLVED)
      : await this.#settled({ attempt, record, commit: found.commit });
  }

  /**
   * A commit the record names settles custody only once the writer's chain shows it is this
   * attempt's own (decision B, #1074 review F-25), in a few reads however far the chain has moved.
   * A record the chain contradicts was altered, and a chain that cannot be read verifies nothing:
   * neither settles anything, and the record stays for a later ask.
   */
  async #fromRecordCommit(record: WriteAttemptRecord, attempt: ObservationAttempt, commit: string): Promise<WriteReceipt> {
    const published = await this.#probe.published(commit, record);
    if (published === 'established') {
      return await this.#settled({ attempt, record, commit });
    }
    return published === 'contradicted' ? await this.#settlementUnknown(record) : this.#indeterminate(record, RECOVERY_UNAVAILABLE);
  }

  /**
   * Settles a commit the chain verified. A conflict after custody reported no settlement means one
   * landed since, which this record may not rebuild: the settlement answers indeterminate, still
   * naming the verified commit (decision B, #1074 review F-27(1)).
   */
  async #settled(published: PublishedAttempt): Promise<WriteReceipt> {
    return await this.#settlement.settle(published);
  }

  /**
   * Its fate is fixed, since its writer's chain has moved on, but it lies further back than a
   * probe reads. Saved as reported, no later sweep reads for it again. A `reconcile` runs this
   * same probe, so it gives this same answer: nothing resolves such an attempt yet.
   */
  async #outOfReach(record: WriteAttemptRecord): Promise<IndeterminateWriteReceipt> {
    try {
      if (!record.reported) {
        await this.#journal.markReported(record.attemptId, null);
      }
    } catch {
      // The next sweep finds it out of reach again, and tries again to save that.
    }
    return this.#indeterminate(record, PUBLICATION_OUT_OF_REACH);
  }

  /** Keeps the known-unpublished outcome until retention evicts it, so every later ask gets this same receipt. */
  async #finishedUnpublished(record: WriteAttemptRecord, cause: string, successor: string | null = null): Promise<UnpublishedWriteReceipt> {
    await this.#settlement.finalize(record, new UnpublishedWriteOutcome(cause, successor));
    return this.#unpublished(record, cause);
  }

  #unpublished(record: WriteAttemptRecord, cause: string): UnpublishedWriteReceipt {
    return new UnpublishedWriteReceipt({ graph: this.#graph, writer: record.premise.writerId, cause, repairHints: repairHintsFor(cause) });
  }

  /**
   * Custody could not say whether it holds a settlement, which is not evidence that it holds none
   * (#1072): the answer stays indeterminate and carries no races. Publication is separate evidence:
   * the commit is reported only when the writer's chain shows it now, never on the record's word,
   * since the record may be altered. A chain that moved past a probe's reach verifies nothing.
   */
  async #settlementUnknown(record: WriteAttemptRecord): Promise<IndeterminateWriteReceipt> {
    const found = await this.#probe.locate(record);
    return this.#indeterminate(record, RECOVERY_UNAVAILABLE, found.kind === 'own' ? found.commit : null);
  }

  #indeterminate(record: WriteAttemptRecord, requirement: string, commit: string | null = null): IndeterminateWriteReceipt {
    return new IndeterminateWriteReceipt({
      graph: this.#graph, writer: record.premise.writerId, attempt: record.attemptId.value, requirement,
      publication: commit === null ? null : new WritePublication(commit),
    });
  }
}

function toOwnerMatcher(owner: WriteAttemptOwnerFilter): (writerId: string) => boolean {
  return typeof owner === 'string' ? (writerId) => writerId === owner : owner;
}

function ownedBy(record: WriteAttemptRecord | null, matches: (writerId: string) => boolean): WriteAttemptRecord | null {
  return record !== null && matches(record.premise.writerId) ? record : null;
}
