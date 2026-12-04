import type WriteAttemptJournalPort from '../../../ports/WriteAttemptJournalPort.ts';
import type LoggerPort from '../../../ports/LoggerPort.ts';
import WarpError from '../../errors/WarpError.ts';
import nullLogger from '../../utils/nullLogger.ts';
import Coordinate from '../../api/Coordinate.ts';
import IndeterminateWriteReceipt from '../../api/IndeterminateWriteReceipt.ts';
import RetainedWriteReceipt from '../../api/RetainedWriteReceipt.ts';
import UnretainedWriteReceipt from '../../api/UnretainedWriteReceipt.ts';
import WriteAdmission from '../../api/WriteAdmission.ts';
import WritePublication from '../../api/WritePublication.ts';
import type ObservationAttempt from '../custody/ObservationAttempt.ts';
import type ObservationCoordinate from '../custody/ObservationCoordinate.ts';
import type ObservationCustodyService from '../custody/ObservationCustodyService.ts';
import ObservationPublicationEvidence from '../custody/ObservationPublicationEvidence.ts';
import ObservationUnretained, { type ObservationUnretainedReason } from '../custody/ObservationUnretained.ts';
import RetainedObservation from '../custody/RetainedObservation.ts';
import type { FinalWriteOutcome } from './FinalizedWriteAttempt.ts';
import RetainedWriteOutcome from './RetainedWriteOutcome.ts';
import UnretainedWriteOutcome from './UnretainedWriteOutcome.ts';
import { publishedWriteCore } from './writeReceiptCore.ts';
import type WriteAttemptRecord from './WriteAttemptRecord.ts';

const SETTLEMENT_UNACKNOWLEDGED: ObservationUnretainedReason = 'settlement-unacknowledged';
const SETTLEMENT_CONFLICT: ObservationUnretainedReason = 'settlement-conflict';
const RETENTION_UNAVAILABLE = 'retention-unavailable';

/** What settling a publication that landed answers: indeterminate only for a settlement conflict. */
export type SettledWriteReceipt = RetainedWriteReceipt | UnretainedWriteReceipt | IndeterminateWriteReceipt;

/** One write's record and the commit it is known to have published. */
export type PublishedRecord = {
  readonly record: WriteAttemptRecord;
  readonly commit: string;
};

/** One publication known to have landed. Its races are the ones its record saved before arming. */
export type PublishedAttempt = PublishedRecord & {
  readonly attempt: ObservationAttempt;
};

/**
 * Turns a publication that landed into its Retained or Unretained receipt, or into an Indeterminate
 * receipt that names its commit while a settlement conflict cannot be established. It can never be
 * called unapplied.
 */
export default class ConeWriteSettlement {
  readonly #graph: string;
  readonly #custody: ObservationCustodyService;
  readonly #journal: WriteAttemptJournalPort;
  readonly #logger: LoggerPort;

  constructor(fields: {
    readonly graph: string;
    readonly custody: ObservationCustodyService;
    readonly journal: WriteAttemptJournalPort;
    readonly logger?: LoggerPort;
  }) {
    this.#graph = fields.graph;
    this.#custody = fields.custody;
    this.#journal = fields.journal;
    this.#logger = fields.logger ?? nullLogger;
    Object.freeze(this);
  }

  async settle(published: PublishedAttempt): Promise<SettledWriteReceipt> {
    return await this.#concluded(published, await this.attempted(published));
  }

  /** The receipt one settle outcome gives; a final outcome also finalizes the record (#1074 decision A). */
  async #concluded(published: PublishedAttempt, settled: RetainedObservation | ObservationUnretainedReason): Promise<SettledWriteReceipt> {
    const { record, commit } = published;
    if (settled instanceof RetainedObservation) {
      await this.finalize(record, new RetainedWriteOutcome({ commit, coordinate: settled.coordinate }));
      return this.retained(published, settled.coordinate);
    }
    if (settled === SETTLEMENT_CONFLICT) {
      return await this.#conflicted(published);
    }
    if (UnretainedWriteOutcome.isFinal(settled)) {
      await this.finalize(record, new UnretainedWriteOutcome({ commit, retention: settled }));
      return this.unretained(published, { retention: settled, attempt: null });
    }
    return this.unretained(published, { retention: settled, attempt: record.attemptId.value });
  }

  /** The write already published, so nothing that goes wrong here may hide that from its receipt. */
  async attempted({ attempt, record, commit }: PublishedAttempt): Promise<RetainedObservation | ObservationUnretainedReason> {
    try {
      const settled = await this.#custody.settle(attempt, {
        core: publishedWriteCore(this.#graph, record, commit),
        publication: new ObservationPublicationEvidence(record.premise.writerId, commit),
      });
      if (settled instanceof RetainedObservation) {
        return settled;
      }
      return settled instanceof ObservationUnretained ? settled.reason : SETTLEMENT_UNACKNOWLEDGED;
    } catch {
      return SETTLEMENT_UNACKNOWLEDGED;
    }
  }

  /**
   * Keeps the authoritative final outcome until retention evicts it. A failure does not change the
   * receipt, which is already true, and is not hidden (#1074 review F-3, F-28): the record stays
   * pending, so `attempts` lists it, journal usage counts it and `reconcile` answers it, and the
   * logger hears it when there is one. The next sweep or ask finds the attempt finished and
   * finalizes it. An unretained outcome's record also keeps its commit, marked reported, so a later
   * sweep or ask checks that commit in a few reads however far the writer's chain has moved (F-27).
   */
  async finalize(record: WriteAttemptRecord, outcome: FinalWriteOutcome): Promise<void> {
    try {
      await this.#journal.finalize(record, outcome);
    } catch (error) {
      const fields = { graph: this.#graph, attempt: record.attemptId.value };
      if (error instanceof WarpError) {
        this.#logger.warn('A write attempt stays pending: its final outcome could not be kept yet', { ...fields, code: error.code });
      } else {
        this.#logger.error('A write attempt stays pending: keeping its final outcome failed with a defect', { ...fields, error: String(error) });
      }
      if (outcome instanceof UnretainedWriteOutcome) {
        await this.#keepCommit(record, outcome.commit);
      }
    }
  }

  /**
   * Custody already holds another core for this attempt. Neither custody nor the chain can show
   * why, so a conflict is never established, and the record's races are never reported as final
   * (#1074 review F-27(1)): the answer is indeterminate and names the commit the chain verified.
   * Nothing is finalized. The record stays pending and keeps that commit, so every later ask and
   * sweep that finds custody holding the other core gives this same answer (review F-45).
   */
  async #conflicted({ record, commit }: PublishedAttempt): Promise<IndeterminateWriteReceipt> {
    await this.#keepCommit(record, commit);
    return new IndeterminateWriteReceipt({
      graph: this.#graph, writer: record.premise.writerId, attempt: record.attemptId.value,
      requirement: RETENTION_UNAVAILABLE, publication: new WritePublication(commit),
    });
  }

  async #keepCommit(record: WriteAttemptRecord, commit: string): Promise<void> {
    try {
      await this.#journal.markReported(record.attemptId, commit);
    } catch {
      // The record stays pending without its commit; a sweep within the chain's reach still finds it.
    }
  }

  retained(published: PublishedRecord, coordinate: ObservationCoordinate): RetainedWriteReceipt {
    return new RetainedWriteReceipt({ ...this.#fields(published), coordinate: Coordinate.parse(coordinate.toString()) });
  }

  unretained(published: PublishedRecord, why: { readonly retention: string; readonly attempt: string | null }): UnretainedWriteReceipt {
    return new UnretainedWriteReceipt({ ...this.#fields(published), ...why });
  }

  #fields({ record, commit }: PublishedRecord): {
    readonly graph: string;
    readonly writer: string;
    readonly outcome: WriteAdmission;
    readonly occurrences: WriteAttemptRecord['occurrences'];
    readonly publication: WritePublication;
  } {
    return {
      graph: this.#graph,
      writer: record.premise.writerId,
      outcome: new WriteAdmission(record.admission, record.races),
      occurrences: record.occurrences,
      publication: new WritePublication(commit),
    };
  }
}
