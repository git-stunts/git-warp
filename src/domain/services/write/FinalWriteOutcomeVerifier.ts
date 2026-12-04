import WriteOutcomeEvidenceMismatchError, { type WriteOutcomeClaim } from '../../errors/WriteOutcomeEvidenceMismatchError.ts';
import WarpError from '../../errors/WarpError.ts';
import type { CustodyPhase } from '../custody/CustodyVocabulary.ts';
import type ObservationCustodyIdentity from '../custody/ObservationCustodyIdentity.ts';
import type ObservationCustodyService from '../custody/ObservationCustodyService.ts';
import ObservationIndeterminate from '../custody/ObservationIndeterminate.ts';
import ObservationPublicationEvidence from '../custody/ObservationPublicationEvidence.ts';
import ObservationPublicationFailed from '../custody/ObservationPublicationFailed.ts';
import ObservationRefused from '../custody/ObservationRefused.ts';
import ResolvedObservation from '../custody/ResolvedObservation.ts';
import RetainedObservation from '../custody/RetainedObservation.ts';
import type UnpublishedWriteOutcome from './UnpublishedWriteOutcome.ts';
import UnpublishedWriteCause, { type FreedCustodyPhase } from './UnpublishedWriteCause.ts';
import type UnretainedWriteOutcome from './UnretainedWriteOutcome.ts';
import type WriteAttemptRecord from './WriteAttemptRecord.ts';
import WriteOutcomeEvidence from './WriteOutcomeEvidence.ts';
import type { WriteChainEvidence, WritePublicationFinding, default as WritePublicationProbe } from './WritePublicationProbe.ts';
import { publishedWriteCore } from './writeReceiptCore.ts';

const STALE_PREDECESSOR = 'stale-predecessor';
type RecoveredCoordinate = Awaited<ReturnType<ObservationCustodyService['recoverCoordinate']>>;
type CustodyPhaseRead = CustodyPhase | ObservationRefused | ObservationIndeterminate;

/**
 * Checks a finalized outcome that names no Coordinate against the evidence it was decided from,
 * before a receipt is rebuilt from it (#1074 review F-11, decision B). The outcome ledger is
 * clone-local and unsigned, so its word alone proves nothing. No check reserves, settles or
 * cancels; custody only completes a storage transition already decided. So asking again gives the
 * same answer while the evidence stays the same.
 * Failing to find a commit is never evidence that an attempt did not publish.
 */
export default class FinalWriteOutcomeVerifier {
  readonly #graph: string;
  readonly #custody: ObservationCustodyService;
  readonly #probe: WritePublicationProbe;

  constructor(fields: { readonly graph: string; readonly custody: ObservationCustodyService; readonly probe: WritePublicationProbe }) {
    this.#graph = fields.graph;
    this.#custody = fields.custody;
    this.#probe = fields.probe;
    Object.freeze(this);
  }

  /**
   * The commit must be this attempt's own and on its writer's chain, and custody must show why it
   * holds no retained core: no settlement, with the same reason settling this record's core gives
   * now (#1074 review F-26). A settlement that holds this core contradicts the outcome; another core
   * leaves a settlement conflict open, since nothing can establish one (review F-27(1)).
   */
  async unretained(record: WriteAttemptRecord, outcome: UnretainedWriteOutcome): Promise<WriteOutcomeEvidence> {
    const published = await this.#probe.published(outcome.commit, record);
    if (published !== 'established') {
      return this.#unless(record, published, 'commit');
    }
    return await this.#unretainedBy(record, outcome, await this.#custody.recoverCoordinate(await this.#identityOf(record)));
  }

  async #unretainedBy(record: WriteAttemptRecord, outcome: UnretainedWriteOutcome, recovered: RecoveredCoordinate): Promise<WriteOutcomeEvidence> {
    if (recovered instanceof RetainedObservation) {
      return await this.#conflicting(record, outcome, recovered);
    }
    if (isUnsettled(recovered)) {
      return outcome.retention === 'settlement-conflict' ? this.#mismatch(record, 'cause') : await this.#unretainableAs(record, outcome);
    }
    return recovered instanceof ObservationPublicationFailed ? this.#mismatch(record, 'outcome') : WriteOutcomeEvidence.unavailable(outcome.commit);
  }

  /** Custody holds no settlement, which only its reason explains: the one settling this record's core gives, worked out without writing. */
  async #unretainableAs(record: WriteAttemptRecord, outcome: UnretainedWriteOutcome): Promise<WriteOutcomeEvidence> {
    const reason = await this.#custody.unretainable(record.attemptId, record.bindings, {
      core: publishedWriteCore(this.#graph, record, outcome.commit),
      publication: new ObservationPublicationEvidence(record.premise.writerId, outcome.commit),
    });
    if (reason instanceof ObservationRefused || reason instanceof ObservationIndeterminate) {
      return WriteOutcomeEvidence.unavailable(outcome.commit);
    }
    return reason === outcome.retention ? WriteOutcomeEvidence.ESTABLISHED : this.#mismatch(record, 'cause');
  }

  /**
   * Custody must show that the attempt can never publish: it was cancelled or never reserved, its
   * settlement records a failed publication, or the chain shows another patch in its place.
   */
  async unpublished(record: WriteAttemptRecord, outcome: UnpublishedWriteOutcome): Promise<WriteOutcomeEvidence> {
    const identity = await this.#identityOf(record);
    const phase = await this.#custody.phaseOf(identity);
    const freed = freedPhase(phase);
    if (freed !== null) {
      return this.#freed(record, outcome, freed);
    }
    if (phase === 'settled') {
      return await this.#settledUnpublished(record, identity, outcome);
    }
    return phase === 'armed' && isStale(outcome) ? await this.#displaced(record, outcome.successor) : await this.#unestablished(record);
  }

  /**
   * It can never arm, so it never published, for a cause of the family that custody's state allows
   * (#1074 review F-26). A failed publication, or any cause outside that family, contradicts it.
   */
  #freed(record: WriteAttemptRecord, outcome: UnpublishedWriteOutcome, phase: FreedCustodyPhase): WriteOutcomeEvidence {
    return new UnpublishedWriteCause(outcome.cause).supportedBy(phase) ? WriteOutcomeEvidence.ESTABLISHED : this.#mismatch(record, 'cause');
  }

  async #settledUnpublished(record: WriteAttemptRecord, identity: ObservationCustodyIdentity, outcome: UnpublishedWriteOutcome): Promise<WriteOutcomeEvidence> {
    const recovered = await this.#custody.recoverCoordinate(identity);
    if (recovered instanceof ObservationPublicationFailed) {
      return isStale(outcome) ? WriteOutcomeEvidence.ESTABLISHED : this.#mismatch(record, 'cause');
    }
    return recovered instanceof RetainedObservation ? this.#mismatch(record, 'outcome') : await this.#unestablished(record);
  }

  /** An armed attempt never settled, so only the chain can show that another patch took its place. */
  async #displaced(record: WriteAttemptRecord, successor: string | null): Promise<WriteOutcomeEvidence> {
    if (successor === null) {
      return await this.#unestablished(record);
    }
    const displaced = await this.#probe.displaced(successor, record);
    return displaced === 'established' ? WriteOutcomeEvidence.ESTABLISHED : this.#unless(record, displaced, 'cause');
  }

  /**
   * Custody holds a settlement, which only a settlement conflict could explain. Custody and the
   * chain can contradict a conflict, but never establish one (#1074 review F-27(1)): a core this
   * record does not rebuild may only mean that the record's races were altered, and the record's
   * races are no evidence. So the answer stays open, naming the commit the chain verified.
   */
  async #conflicting(record: WriteAttemptRecord, outcome: UnretainedWriteOutcome, retained: RetainedObservation): Promise<WriteOutcomeEvidence> {
    if (outcome.retention !== 'settlement-conflict') {
      return this.#mismatch(record, 'outcome');
    }
    const { commit } = outcome;
    const resolved = await this.#custody.resolve(retained.coordinate);
    if (resolved instanceof ResolvedObservation && this.#custody.holdsCore(resolved, publishedWriteCore(this.#graph, record, commit))) {
      return this.#mismatch(record, 'outcome');
    }
    return WriteOutcomeEvidence.unavailable(commit);
  }

  /**
   * No evidence settles it: an own commit on the chain contradicts it, and anything else leaves it
   * open. So does a chain whose read failed with a typed host failure; a defect rejects (review F-39).
   */
  async #unestablished(record: WriteAttemptRecord): Promise<WriteOutcomeEvidence> {
    const found = await this.#located(record);
    return found?.kind === 'own' ? this.#mismatch(record, 'outcome') : WriteOutcomeEvidence.unavailable(null);
  }

  /** What the chain shows, or null when the host failed the read with a typed failure; a defect rejects. */
  async #located(record: WriteAttemptRecord): Promise<WritePublicationFinding | null> {
    try {
      return await this.#probe.locate(record);
    } catch (error) {
      if (error instanceof WarpError) {
        return null;
      }
      throw error;
    }
  }

  /** Evidence the chain contradicts rejects; evidence it could not read leaves the outcome open. */
  #unless(record: WriteAttemptRecord, evidence: WriteChainEvidence, claim: WriteOutcomeClaim): WriteOutcomeEvidence {
    return evidence === 'contradicted' ? this.#mismatch(record, claim) : WriteOutcomeEvidence.unavailable(null);
  }

  async #identityOf(record: WriteAttemptRecord): Promise<ObservationCustodyIdentity> {
    return await this.#custody.identityOf(record.attemptId, record.bindings);
  }

  #mismatch(record: WriteAttemptRecord, claim: WriteOutcomeClaim): never {
    throw new WriteOutcomeEvidenceMismatchError(record.attemptId.value, claim);
  }
}

/** The chain or a failed publication, not a cancellation, decided it. */
function isStale(outcome: UnpublishedWriteOutcome): boolean {
  return outcome.cause === STALE_PREDECESSOR;
}

/** Custody holds no settlement for the attempt. */
function isUnsettled(recovered: RecoveredCoordinate): boolean {
  return recovered instanceof ObservationRefused && recovered.reason === 'not-settled';
}

/** Cancelled, or never reserved: custody records are never removed, so either is established absence of an arm. */
function freedPhase(phase: CustodyPhaseRead): FreedCustodyPhase | null {
  if (phase === 'cancelled') {
    return phase;
  }
  return phase instanceof ObservationRefused && phase.reason === 'not-reserved' ? 'not-reserved' : null;
}
