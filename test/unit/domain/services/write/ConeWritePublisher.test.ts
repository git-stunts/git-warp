import { describe, expect, it, vi, type MockInstance } from 'vitest';
import { GitRepositoryLockedError } from '@git-stunts/plumbing/errors';
import IndeterminateWriteReceipt from '../../../../../src/domain/api/IndeterminateWriteReceipt.ts';
import UnpublishedWriteReceipt from '../../../../../src/domain/api/UnpublishedWriteReceipt.ts';
import ObservationSupportUnavailableError from '../../../../../src/domain/errors/ObservationSupportUnavailableError.ts';
import PersistenceError from '../../../../../src/domain/errors/PersistenceError.ts';
import WriteAttemptJournalUnavailableError from '../../../../../src/domain/errors/WriteAttemptJournalUnavailableError.ts';
import WriteOutcomeTooLargeError from '../../../../../src/domain/errors/WriteOutcomeTooLargeError.ts';
import WriterError from '../../../../../src/domain/errors/WriterError.ts';
import ObservationAdmitted from '../../../../../src/domain/services/custody/ObservationAdmitted.ts';
import ObservationAttempt from '../../../../../src/domain/services/custody/ObservationAttempt.ts';
import ObservationAttemptId from '../../../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationBindings from '../../../../../src/domain/services/custody/ObservationBindings.ts';
import ObservationBudget from '../../../../../src/domain/services/custody/ObservationBudget.ts';
import ObservationCustodyIdentity from '../../../../../src/domain/services/custody/ObservationCustodyIdentity.ts';
import type ObservationCustodyService from '../../../../../src/domain/services/custody/ObservationCustodyService.ts';
import ObservationDependencyClaim from '../../../../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationDigest from '../../../../../src/domain/services/custody/ObservationDigest.ts';
import ObservationIndeterminate from '../../../../../src/domain/services/custody/ObservationIndeterminate.ts';
import ObservationKnownUnpublished from '../../../../../src/domain/services/custody/ObservationKnownUnpublished.ts';
import ObservationPreparation from '../../../../../src/domain/services/custody/ObservationPreparation.ts';
import ObservationPrepared from '../../../../../src/domain/services/custody/ObservationPrepared.ts';
import ObservationPublicationFailed from '../../../../../src/domain/services/custody/ObservationPublicationFailed.ts';
import ObservationPublicationPermission from '../../../../../src/domain/services/custody/ObservationPublicationPermission.ts';
import ObservationQuestion from '../../../../../src/domain/services/custody/ObservationQuestion.ts';
import ObservationReconcileOnly from '../../../../../src/domain/services/custody/ObservationReconcileOnly.ts';
import ObservationRefused from '../../../../../src/domain/services/custody/ObservationRefused.ts';
import ObservationUnretained from '../../../../../src/domain/services/custody/ObservationUnretained.ts';
import ObservationWritePremise from '../../../../../src/domain/services/custody/ObservationWritePremise.ts';
import ConeWritePublisher from '../../../../../src/domain/services/write/ConeWritePublisher.ts';
import ConeWriteSettlement from '../../../../../src/domain/services/write/ConeWriteSettlement.ts';
import LoweredConeWrite from '../../../../../src/domain/services/write/LoweredConeWrite.ts';
import type PatchEntryFold from '../../../../../src/domain/services/write/PatchEntryFold.ts';
import type WritePublicationProbe from '../../../../../src/domain/services/write/WritePublicationProbe.ts';
import type { PatchBuilder } from '../../../../../src/domain/services/PatchBuilder.ts';
import type WriteAttemptJournalPort from '../../../../../src/ports/WriteAttemptJournalPort.ts';
import UnpublishedWriteOutcome from '../../../../../src/domain/services/write/UnpublishedWriteOutcome.ts';
import StubbedWriteAttemptJournal from '../../../../helpers/StubbedWriteAttemptJournal.ts';

const OID = 'c'.repeat(40);
const BINDINGS = new ObservationBindings({
  basis: OID, observer: 'writer:alice', question: new ObservationQuestion('q', 1), purpose: 'p',
  budget: new ObservationBudget({ records: 1, bytes: 1, work: 1 }), evidence: [],
  dependencies: ObservationDependencyClaim.NONE,
  writePremise: new ObservationWritePremise({ intents: new ObservationDigest('b'.repeat(64)), writerId: 'alice', predecessor: OID }),
});

/** A real settlement that finalizes through the stubbed journal, but whose `settle` these cases never reach. */
class UnsettlingSettlement extends ConeWriteSettlement {
  override settle(): Promise<never> {
    return Promise.reject(new Error('not reached'));
  }
}

type Stubs = {
  readonly custody?: Partial<Record<keyof ObservationCustodyService, () => Promise<object>>>;
  readonly commit?: () => Promise<object>;
  readonly probe?: Partial<Record<'proves' | 'locate', () => Promise<boolean | object>>>;
  readonly save?: WriteAttemptJournalPort['save'];
  readonly markReported?: WriteAttemptJournalPort['markReported'];
  readonly finalize?: WriteAttemptJournalPort['finalize'];
};

function publisherOf(stubs: Stubs): { readonly publisher: ConeWritePublisher; readonly lowered: LoweredConeWrite; readonly finalize: MockInstance<WriteAttemptJournalPort['finalize']> } {
  const journal = new StubbedWriteAttemptJournal({
    save: stubs.save ?? (() => Promise.resolve()),
    markReported: stubs.markReported ?? (() => Promise.resolve(true)),
    ...(stubs.finalize === undefined ? {} : { finalize: stubs.finalize }),
  });
  const finalize = vi.spyOn(journal, 'finalize');
  const attempt = { identity: {} } as ObservationAttempt;
  const custody = {
    resume: () => Promise.resolve(new ObservationAdmitted(attempt, 'reserved')),
    prepare: () => Promise.resolve(Object.create(ObservationPrepared.prototype)),
    authorizePublication: () => Promise.resolve(Object.create(ObservationPublicationPermission.prototype)),
    cancel: () => Promise.resolve(new ObservationKnownUnpublished(attempt)),
    ...stubs.custody,
  } as unknown as ObservationCustodyService;
  return {
    finalize,
    lowered: new LoweredConeWrite({
      writer: 'alice', bindings: BINDINGS, admission: 'derived', races: [], occurrences: [],
      builder: { commitWithEvidence: stubs.commit ?? (() => Promise.resolve({ sha: OID })) } as unknown as PatchBuilder,
      fold: { fold: () => Promise.resolve() } as unknown as PatchEntryFold,
    }),
    publisher: new ConeWritePublisher({
      graph: 'g', custody, clock: () => 1,
      journal,
      attempts: { next: () => new ObservationAttemptId('a'.repeat(32)) },
      probe: { proves: () => Promise.resolve(true), locate: () => Promise.resolve({ kind: 'none' }), ...stubs.probe } as unknown as WritePublicationProbe,
      settlement: new UnsettlingSettlement({ graph: 'g', custody, journal }),
    }),
  };
}

function conflict(): WriterError {
  const error = new WriterError('moved', { code: 'WRITER_CAS_CONFLICT' });
  error.actualSha = 'd'.repeat(40);
  return error;
}

const NOT_REVOKED = (): Promise<null> => Promise.resolve(null);

/** A held ref lock, as the history adapter types it: a retry can clear it (#1079). */
const REF_IO = new PersistenceError('Ref I/O error: refs/warp-local/g/write-attempts/a', PersistenceError.E_REF_IO);
const JOURNAL_UNAVAILABLE = new WriteAttemptJournalUnavailableError('update a record ref', REF_IO);
const LOCKED = new GitRepositoryLockedError('Git command failed: repository is locked', 'ExecutionOrchestrator.orchestrate', { code: 128, stderr: 'fatal: Unable to create index.lock' });
const SUPPORT_UNAVAILABLE = new ObservationSupportUnavailableError('read a ref', LOCKED);

/** The attempt the publisher's first id names, as custody would build it. */
const ATTEMPT_ID = new ObservationAttemptId('a'.repeat(32));
const RESERVED_ATTEMPT = new ObservationAttempt({
  preparation: new ObservationPreparation(ATTEMPT_ID, BINDINGS),
  identity: new ObservationCustodyIdentity(ATTEMPT_ID, new ObservationDigest('d'.repeat(64))),
  bytes: Uint8Array.of(1),
});

/** Failures that no adapter typed as unavailable (#1109): defects, a thrown non-error and corruption. Each must reject. */
const UNTYPED: ReadonlyArray<readonly [string, Error | string]> = [
  ['a TypeError', new TypeError("Cannot read properties of undefined (reading 'oid')")],
  ['a RangeError', new RangeError('Invalid array length')],
  ['a thrown non-error', 'not an error'],
  ['corruption', new PersistenceError('Missing Git object', PersistenceError.E_MISSING_OBJECT)],
];

describe('ConeWritePublisher before permission', () => {
  it('reports unpublished when the journal is unavailable, having reserved nothing', async () => {
    const resume = vi.fn(() => Promise.reject(new Error('not reached')));
    const { publisher, lowered } = publisherOf({ save: () => Promise.reject(JOURNAL_UNAVAILABLE), custody: { resume } });

    const receipt = await publisher.publish(lowered, NOT_REVOKED);

    expect(receipt).toBeInstanceOf(UnpublishedWriteReceipt);
    expect(receipt instanceof UnpublishedWriteReceipt ? receipt.cause : '').toBe('attempt-journal-unavailable');
    expect(resume).not.toHaveBeenCalled();
  });

  it.each(UNTYPED)('rejects a journal save that fails with %s, having reserved nothing', async (_name, failure) => {
    const resume = vi.fn(() => Promise.reject(new Error('not reached')));
    const { publisher, lowered } = publisherOf({ save: () => Promise.reject(failure), custody: { resume } });

    await expect(publisher.publish(lowered, NOT_REVOKED)).rejects.toBe(failure);
    expect(resume).not.toHaveBeenCalled();
  });

  it.each(UNTYPED)('rejects a preparation that fails with %s, and cancels and finalizes the attempt it reserved', async (_name, failure) => {
    const cancel = vi.fn(() => Promise.resolve(new ObservationKnownUnpublished(RESERVED_ATTEMPT)));
    const { publisher, lowered, finalize } = publisherOf({ custody: { prepare: () => Promise.reject(failure), cancel } });

    await expect(publisher.publish(lowered, NOT_REVOKED)).rejects.toBe(failure);
    expect(cancel).toHaveBeenCalledOnce();
    expect(finalize).toHaveBeenCalledOnce();
  });

  it('still rejects with the preparation failure when removing the cancelled record fails, leaving it for the sweep', async () => {
    const failure = new RangeError('Invalid array length');
    const cancel = vi.fn(() => Promise.resolve(new ObservationKnownUnpublished(RESERVED_ATTEMPT)));
    const { publisher, lowered, finalize } = publisherOf({
      custody: { prepare: () => Promise.reject(failure), cancel },
      finalize: () => Promise.reject(REF_IO),
    });

    await expect(publisher.publish(lowered, NOT_REVOKED)).rejects.toBe(failure);
    expect(finalize).toHaveBeenCalledOnce();
  });

  it.each([
    ['indeterminate', new ObservationIndeterminate('cancellation', REF_IO)],
    ['refused', new ObservationRefused('contention')],
    ['reconcile-only', new ObservationReconcileOnly(RESERVED_ATTEMPT)],
  ])('keeps the record of a rejected preparation whose cancel is %s, since it may still hold a slot', async (_name, outcome) => {
    const failure = new RangeError('Invalid array length');
    const cancel = vi.fn(() => Promise.resolve(outcome));
    const { publisher, lowered, finalize } = publisherOf({ custody: { prepare: () => Promise.reject(failure), cancel } });

    await expect(publisher.publish(lowered, NOT_REVOKED)).rejects.toBe(failure);
    expect(cancel).toHaveBeenCalledOnce();
    expect(finalize).not.toHaveBeenCalled();
  });

  it('still rejects with the preparation failure when cancelling the attempt throws, and keeps the record', async () => {
    const failure = new RangeError('Invalid array length');
    const cancel = vi.fn(() => Promise.reject(new Error('cancel went away')));
    const { publisher, lowered, finalize } = publisherOf({ custody: { prepare: () => Promise.reject(failure), cancel } });

    await expect(publisher.publish(lowered, NOT_REVOKED)).rejects.toBe(failure);
    expect(cancel).toHaveBeenCalledOnce();
    expect(finalize).not.toHaveBeenCalled();
  });

  it('still rejects with the access port failure when cancelling the attempt throws, and keeps the record', async () => {
    const failure = new RangeError('boundary went away');
    const cancel = vi.fn(() => Promise.reject(new Error('cancel went away')));
    const { publisher, lowered, finalize } = publisherOf({ custody: { cancel } });

    await expect(publisher.publish(lowered, () => Promise.reject(failure))).rejects.toBe(failure);
    expect(cancel).toHaveBeenCalledOnce();
    expect(finalize).not.toHaveBeenCalled();
  });

  it('reports retention-unavailable for unavailable support, and keeps the record for the sweep', async () => {
    const cancel = vi.fn(() => Promise.reject(new Error('not reached')));
    const { publisher, lowered, finalize } = publisherOf({
      custody: { prepare: () => Promise.resolve(new ObservationIndeterminate('preparation', SUPPORT_UNAVAILABLE)), cancel },
    });

    const receipt = await publisher.publish(lowered, NOT_REVOKED);

    expect(receipt instanceof UnpublishedWriteReceipt ? receipt.cause : '').toBe('retention-unavailable');
    expect(cancel).not.toHaveBeenCalled();
    expect(finalize).not.toHaveBeenCalled();
  });

  it('cancels an attempt whose preparation is refused, and finalizes it unpublished with its cause', async () => {
    const cancel = vi.fn(() => Promise.resolve(new ObservationKnownUnpublished({ identity: {} } as ObservationAttempt)));
    const { publisher, lowered, finalize } = publisherOf({ custody: { prepare: () => Promise.resolve(new ObservationRefused('frontier-limit')), cancel } });

    const receipt = await publisher.publish(lowered, NOT_REVOKED);

    expect(receipt instanceof UnpublishedWriteReceipt ? receipt.cause : '').toBe('retention-refused-frontier-limit');
    expect(receipt instanceof UnpublishedWriteReceipt ? receipt.repairHints.map((hint) => hint.code) : []).toEqual(['frontier_limit_reached']);
    expect(receipt instanceof UnpublishedWriteReceipt ? receipt.repairHints[0]?.message : '').toContain('docs/topics/getting-started.md');
    // Oracle: the 4 MiB frontier measured with the production codec for each object format (#1197, F3).
    expect(receipt instanceof UnpublishedWriteReceipt ? receipt.repairHints[0]?.message : '').toContain('about 36,800 to 72,300 with SHA-1 object IDs, about 30,400 to 51,100 with SHA-256');
    expect(cancel).toHaveBeenCalledOnce();
    expect(finalize).toHaveBeenCalledOnce();
    expect(finalize.mock.calls[0]?.[1]).toEqual(new UnpublishedWriteOutcome('retention-refused-frontier-limit'));
  });

  it('keeps the record of an attempt it could not cancel, which still holds a slot', async () => {
    const { publisher, lowered, finalize } = publisherOf({ custody: { prepare: () => Promise.resolve(new ObservationRefused('frontier-limit')), cancel: () => Promise.resolve({}) } });

    await publisher.publish(lowered, NOT_REVOKED);

    expect(finalize).not.toHaveBeenCalled();
  });

  it('repeats a preparation another builder holds', async () => {
    const prepare = vi.fn()
      .mockResolvedValueOnce(new ObservationRefused('construction-contended'))
      .mockResolvedValueOnce(new ObservationRefused('frontier-limit'));
    const { publisher, lowered } = publisherOf({ custody: { prepare } });

    const receipt = await publisher.publish(lowered, NOT_REVOKED);

    expect(prepare).toHaveBeenCalledTimes(2);
    expect(receipt instanceof UnpublishedWriteReceipt ? receipt.cause : '').toBe('retention-refused-frontier-limit');
  });

  it('cancels an attempt whose authority was revoked before arming, and finalizes it unpublished with that cause', async () => {
    const cancel = vi.fn(() => Promise.resolve(new ObservationKnownUnpublished(RESERVED_ATTEMPT)));
    const { publisher, lowered, finalize } = publisherOf({ custody: { cancel } });

    const receipt = await publisher.publish(lowered, () => Promise.resolve('authority-changed'));

    expect(receipt instanceof UnpublishedWriteReceipt ? receipt.cause : '').toBe('authority-changed');
    expect(cancel).toHaveBeenCalledOnce();
    expect(finalize.mock.calls.map((call) => call[1])).toEqual([new UnpublishedWriteOutcome('authority-changed')]);
  });

  it('finalizes an attempt custody says was cancelled as unpublished', async () => {
    const attempt = { identity: {} } as ObservationAttempt;
    const { publisher, lowered, finalize } = publisherOf({ custody: { prepare: () => Promise.resolve(new ObservationKnownUnpublished(attempt)) } });

    const receipt = await publisher.publish(lowered, NOT_REVOKED);

    expect(receipt instanceof UnpublishedWriteReceipt ? receipt.cause : '').toBe('attempt-cancelled');
    expect(finalize).toHaveBeenCalledOnce();
  });
});

describe('ConeWritePublisher after permission', () => {
  it('stays indeterminate when a commit it was handed does not prove out', async () => {
    const { publisher, lowered } = publisherOf({ probe: { proves: () => Promise.resolve(false) } });

    expect(await publisher.publish(lowered, NOT_REVOKED)).toBeInstanceOf(IndeterminateWriteReceipt);
  });

  it('stays indeterminate when the chain cannot be read after a failure', async () => {
    const { publisher, lowered } = publisherOf({
      commit: () => Promise.reject(new Error('disk')),
      probe: { locate: () => Promise.reject(new Error('still broken')) },
    });

    expect(await publisher.publish(lowered, NOT_REVOKED)).toBeInstanceOf(IndeterminateWriteReceipt);
  });

  it('reports a lost race unpublished however recording it goes, and keeps the record', async () => {
    const { publisher, lowered, finalize } = publisherOf({
      commit: () => Promise.reject(conflict()),
      probe: { locate: () => Promise.resolve({ kind: 'other' }) },
      custody: { settleFailedPublication: () => Promise.reject(new Error('store went away')) },
    });

    const receipt = await publisher.publish(lowered, NOT_REVOKED);

    expect(receipt instanceof UnpublishedWriteReceipt ? receipt.cause : '').toBe('stale-predecessor');
    expect(finalize).not.toHaveBeenCalled();
  });

  it('finalizes a lost race unpublished once custody settles it as failed', async () => {
    const { publisher, lowered, finalize } = publisherOf({
      commit: () => Promise.reject(conflict()),
      probe: { locate: () => Promise.resolve({ kind: 'other' }) },
      custody: { settleFailedPublication: () => Promise.resolve(new ObservationPublicationFailed(RESERVED_ATTEMPT.identity)) },
    });

    const receipt = await publisher.publish(lowered, NOT_REVOKED);

    expect(receipt instanceof UnpublishedWriteReceipt ? receipt.cause : '').toBe('stale-predecessor');
    expect(finalize.mock.calls.map((call) => call[1])).toEqual([new UnpublishedWriteOutcome('stale-predecessor')]);
  });

  it('does not take a compare-and-swap error as proof, since the chain found nothing', async () => {
    const { publisher, lowered } = publisherOf({ commit: () => Promise.reject(conflict()) });

    expect(await publisher.publish(lowered, NOT_REVOKED)).toBeInstanceOf(IndeterminateWriteReceipt);
  });

  it('reports indeterminate when custody already holds another outcome for a lost race', async () => {
    const { publisher, lowered } = publisherOf({
      commit: () => Promise.reject(conflict()),
      probe: { locate: () => Promise.resolve({ kind: 'other' }) },
      custody: { settleFailedPublication: () => Promise.resolve(new ObservationRefused('settlement-mismatch')) },
    });

    expect(await publisher.publish(lowered, NOT_REVOKED)).toBeInstanceOf(IndeterminateWriteReceipt);
  });

  it('reports indeterminate when settling the failure conflicts with what custody holds', async () => {
    const { publisher, lowered } = publisherOf({
      commit: () => Promise.reject(conflict()),
      probe: { locate: () => Promise.resolve({ kind: 'other' }) },
      custody: { settleFailedPublication: () => Promise.resolve(new ObservationUnretained({ identity: {} } as ObservationAttempt, 'settlement-conflict')) },
    });

    expect(await publisher.publish(lowered, NOT_REVOKED)).toBeInstanceOf(IndeterminateWriteReceipt);
  });

  it('still reports indeterminate when marking the record fails', async () => {
    const { publisher, lowered } = publisherOf({ commit: () => Promise.reject(new Error('disk')), markReported: () => Promise.reject(new Error('full')) });

    expect(await publisher.publish(lowered, NOT_REVOKED)).toBeInstanceOf(IndeterminateWriteReceipt);
  });
});

describe('ConeWritePublisher refuses a write whose outcome the journal could not keep (#1074 review F-3)', () => {
  it('gives an unpublished receipt with its repair hint, having reserved and published nothing', async () => {
    const resume = vi.fn(() => Promise.reject(new Error('not reached')));
    const commit = vi.fn(() => Promise.reject(new Error('not reached')));
    const tooLarge = new WriteOutcomeTooLargeError({ attempt: 'a'.repeat(32), bytes: 6 * 1024 * 1024, limit: 5 * 1024 * 1024 });
    const { publisher, lowered } = publisherOf({ save: () => Promise.reject(tooLarge), custody: { resume }, commit });

    const receipt = await publisher.publish(lowered, NOT_REVOKED);

    expect(receipt instanceof UnpublishedWriteReceipt ? [receipt.cause, receipt.repairHints.map(({ code }) => code)] : null)
      .toEqual(['write-outcome-too-large', ['write_outcome_too_large']]);
    expect(resume).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });

  it('keeps a long revocation cause whole, in its receipt and its outcome alike (#1074 review F-34)', async () => {
    const { publisher, lowered, finalize } = publisherOf({});
    const cause = `access-denied: ${'x'.repeat(64 * 1024)}`;

    const receipt = await publisher.publish(lowered, () => Promise.resolve(cause));

    expect(receipt instanceof UnpublishedWriteReceipt ? receipt.cause : null).toBe(cause);
    expect(finalize).toHaveBeenCalledWith(expect.anything(), new UnpublishedWriteOutcome(cause));
  });
});
