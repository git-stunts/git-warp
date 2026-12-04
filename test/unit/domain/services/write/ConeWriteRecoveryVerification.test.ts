import { describe, expect, it } from 'vitest';
import IndeterminateWriteReceipt from '../../../../../src/domain/api/IndeterminateWriteReceipt.ts';
import UnpublishedWriteReceipt from '../../../../../src/domain/api/UnpublishedWriteReceipt.ts';
import UnretainedWriteReceipt from '../../../../../src/domain/api/UnretainedWriteReceipt.ts';
import type { WriteReceipt } from '../../../../../src/domain/api/WriteReceipt.ts';
import WriteOutcomeEvidenceMismatchError from '../../../../../src/domain/errors/WriteOutcomeEvidenceMismatchError.ts';
import CustodyAcknowledged from '../../../../../src/domain/services/custody/CustodyAcknowledged.ts';
import WriteOccurrence from '../../../../../src/domain/api/WriteOccurrence.ts';
import CustodyEvidence from '../../../../../src/domain/services/custody/CustodyEvidence.ts';
import ObservationCustodyPage from '../../../../../src/domain/services/custody/ObservationCustodyPage.ts';
import ObservationCustodyRoots from '../../../../../src/domain/services/custody/ObservationCustodyRoots.ts';
import WriteAttemptRecord from '../../../../../src/domain/services/write/WriteAttemptRecord.ts';
import CustodyIndeterminate from '../../../../../src/domain/services/custody/CustodyIndeterminate.ts';
import CustodyRefused from '../../../../../src/domain/services/custody/CustodyRefused.ts';
import type { CustodyPhase } from '../../../../../src/domain/services/custody/CustodyVocabulary.ts';
import ObservationAttemptId from '../../../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationCoordinate from '../../../../../src/domain/services/custody/ObservationCoordinate.ts';
import ObservationCustodyService from '../../../../../src/domain/services/custody/ObservationCustodyService.ts';
import ConeWriteRecovery from '../../../../../src/domain/services/write/ConeWriteRecovery.ts';
import ConeWriteSettlement from '../../../../../src/domain/services/write/ConeWriteSettlement.ts';
import type { FinalWriteOutcome } from '../../../../../src/domain/services/write/FinalizedWriteAttempt.ts';
import RetainedWriteOutcome from '../../../../../src/domain/services/write/RetainedWriteOutcome.ts';
import UnpublishedWriteOutcome from '../../../../../src/domain/services/write/UnpublishedWriteOutcome.ts';
import UnretainedWriteOutcome from '../../../../../src/domain/services/write/UnretainedWriteOutcome.ts';
import WritePublicationProbe, { type WritePublicationHistory } from '../../../../../src/domain/services/write/WritePublicationProbe.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import ObservationCustodyCborCodec from '../../../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import codec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import MemoryWriteAttemptJournal from '../../../../helpers/MemoryWriteAttemptJournal.ts';
import { ScriptedCustody, ScriptedSupport, inspectionAt } from '../../../../helpers/ScriptedObservationPorts.ts';
import ScriptedWriterChain, { ATTEMPT, OTHER_ATTEMPT, OTHER_COMMIT, OWN_COMMIT, PREDECESSOR, UnreadableWriterChain, chainedAttemptRecord } from '../../../../helpers/ScriptedWriterChain.ts';

/**
 * #1074 review F-11: a finalized outcome is answered only once custody and the writer's chain
 * establish it. Evidence that cannot be read gives an indeterminate receipt; evidence that
 * contradicts the outcome ledger entry (its commit, attempt, outcome or cause) rejects.
 */
/** A custody ledger whose inspection shows `phase` and whose settlement evidence is `settlement`. */
function ledgerAt(phase: CustodyPhase | CustodyRefused | CustodyIndeterminate, settlement: CustodyRefused | CustodyIndeterminate = new CustodyRefused('not-settled')): ScriptedCustody {
  const ledger = new ScriptedCustody();
  ledger.inspected = typeof phase === 'string' ? inspectionAt(phase) : phase;
  ledger.reconciled = new CustodyAcknowledged('recovered', typeof phase === 'string' ? phase : 'armed');
  ledger.evidence.settlement = settlement;
  return ledger;
}

function unavailable(): CustodyIndeterminate {
  return new CustodyIndeterminate(new Error('custody ledger read failed'));
}

/** Asks for the attempt, whose outcome the ledger holds as `outcome`. */
async function answerOf(outcome: FinalWriteOutcome, chain: WritePublicationHistory, ledger: ScriptedCustody, record = chainedAttemptRecord()): Promise<WriteReceipt | null> {
  const journal = new MemoryWriteAttemptJournal();
  await journal.finalize(record, outcome);
  const custody = new ObservationCustodyService({
    custody: ledger, support: new ScriptedSupport(), codec: new ObservationCustodyCborCodec(codec), crypto: new NodeCryptoAdapter(),
    attempts: { next: () => new ObservationAttemptId('9'.repeat(32)) },
  });
  const recovery = new ConeWriteRecovery({
    graph: 'g', clock: () => 1, journal, custody,
    probe: new WritePublicationProbe({ graph: 'g', history: chain, messages: DEFAULT_COMMIT_MESSAGE_CODEC }),
    settlement: new ConeWriteSettlement({ graph: 'g', custody, journal }),
  });
  return await recovery.reconcile('alice', ATTEMPT);
}

async function refusalOf(answer: Promise<unknown>): Promise<unknown> {
  return await answer.then(() => null, (error: unknown) => error);
}

/** What a receipt says, so two asks can be compared. */
function said(receipt: WriteReceipt | null): readonly [string, string | null] {
  if (receipt instanceof IndeterminateWriteReceipt) {
    return [`indeterminate:${receipt.requirement}`, receipt.publication?.toString() ?? null];
  }
  if (receipt instanceof UnpublishedWriteReceipt) {
    return [`unpublished:${receipt.cause}`, null];
  }
  return receipt instanceof UnretainedWriteReceipt ? ['unretained', receipt.publication.toString()] : [String(receipt), null];
}

/** Alice's attempt whose core is over custody's 4 MiB page, so custody can never retain it. */
function largeRecord(): WriteAttemptRecord {
  const { preparation, admission, races, savedAt } = chainedAttemptRecord();
  return new WriteAttemptRecord({ preparation, admission, races, savedAt, occurrences: [new WriteOccurrence(0, 'x'.repeat(4_300_000))] });
}

/** An armed attempt with no settlement, whose preparation evidence custody can read. */
function preparedLedger(): ScriptedCustody {
  const ledger = ledgerAt('armed');
  ledger.evidence.preparation = new CustodyEvidence('armed', new ObservationCustodyPage(Uint8Array.of(1, 2, 3), new ObservationCustodyRoots([], [])));
  return ledger;
}

const tooLarge = (commit = OWN_COMMIT): UnretainedWriteOutcome => new UnretainedWriteOutcome({ commit, retention: 'evidence-too-large' });

describe('an unretained outcome is answered only once custody and the chain establish it (#1074 review F-11)', () => {
  it('answers it when the commit is its own on the chain, custody holds no settlement and its core is too large to keep, the same each time', async () => {
    const first = await answerOf(tooLarge(), new ScriptedWriterChain(OWN_COMMIT), preparedLedger(), largeRecord());

    expect(said(first)).toEqual(['unretained', OWN_COMMIT]);
    expect(said(await answerOf(tooLarge(), new ScriptedWriterChain(OWN_COMMIT), preparedLedger(), largeRecord()))).toEqual(said(first));
  });

  it.each([
    ['a reason custody would not give for its core', new UnretainedWriteOutcome({ commit: OWN_COMMIT, retention: 'evidence-undecodable' }), largeRecord],
    ['too large for a core custody can keep', tooLarge(), chainedAttemptRecord],
    ['undecodable for a core custody can keep', new UnretainedWriteOutcome({ commit: OWN_COMMIT, retention: 'evidence-undecodable' }), chainedAttemptRecord],
  ])('rejects a cause that is %s (review F-26)', async (_label, outcome, recordOf) => {
    expect(await refusalOf(answerOf(outcome, new ScriptedWriterChain(OWN_COMMIT), preparedLedger(), recordOf()))).toMatchObject({ claim: 'cause' });
  });

  it('is indeterminate, naming the verified commit, while custody cannot read the preparation it would work the reason out from', async () => {
    expect(said(await answerOf(tooLarge(), new ScriptedWriterChain(OWN_COMMIT), ledgerAt('armed'), largeRecord()))).toEqual(['indeterminate:retention-unavailable', OWN_COMMIT]);
  });

  it('rejects a commit that is another attempt\'s', async () => {
    const refused = await refusalOf(answerOf(tooLarge(OTHER_COMMIT), new ScriptedWriterChain(OTHER_COMMIT), ledgerAt('armed')));

    expect(refused).toBeInstanceOf(WriteOutcomeEvidenceMismatchError);
    expect(refused).toMatchObject({ attempt: ATTEMPT, claim: 'commit', code: 'E_WRITE_OUTCOME_EVIDENCE_MISMATCH' });
  });

  it('rejects its own commit once the chain no longer holds it', async () => {
    expect(await refusalOf(answerOf(tooLarge(), new ScriptedWriterChain(OTHER_COMMIT), ledgerAt('armed')))).toMatchObject({ claim: 'commit' });
  });

  it('rejects a settlement conflict where custody holds no settlement', async () => {
    const conflict = new UnretainedWriteOutcome({ commit: OWN_COMMIT, retention: 'settlement-conflict' });

    expect(await refusalOf(answerOf(conflict, new ScriptedWriterChain(OWN_COMMIT), ledgerAt('armed')))).toMatchObject({ claim: 'cause' });
  });

  it('is indeterminate, naming no commit, while the chain cannot be read', async () => {
    expect(said(await answerOf(tooLarge(), new UnreadableWriterChain(OWN_COMMIT), ledgerAt('armed')))).toEqual(['indeterminate:retention-unavailable', null]);
  });

  it('is indeterminate, naming no commit, for a commit the chain cannot read', async () => {
    expect(said(await answerOf(tooLarge('a'.repeat(40)), new ScriptedWriterChain(OWN_COMMIT), ledgerAt('armed')))).toEqual(['indeterminate:retention-unavailable', null]);
  });

  it('is indeterminate, naming the verified commit, while custody cannot be read', async () => {
    expect(said(await answerOf(tooLarge(), new ScriptedWriterChain(OWN_COMMIT), ledgerAt('armed', unavailable())))).toEqual(['indeterminate:retention-unavailable', OWN_COMMIT]);
  });
});

describe('an unpublished outcome is answered only once custody or the chain establish it (#1074 review F-11)', () => {
  it('answers a cancelled attempt, the same each time', async () => {
    const outcome = new UnpublishedWriteOutcome('attempt-cancelled');
    const first = await answerOf(outcome, new ScriptedWriterChain(PREDECESSOR), ledgerAt('cancelled'));

    expect(said(first)).toEqual(['unpublished:attempt-cancelled', null]);
    expect(said(await answerOf(outcome, new ScriptedWriterChain(PREDECESSOR), ledgerAt('cancelled')))).toEqual(said(first));
  });

  it('answers an attempt custody never reserved', async () => {
    const outcome = new UnpublishedWriteOutcome('retention-capacity-exhausted');

    expect(said(await answerOf(outcome, new ScriptedWriterChain(PREDECESSOR), ledgerAt(new CustodyRefused('not-reserved'))))).toEqual(['unpublished:retention-capacity-exhausted', null]);
  });

  it('answers a stale predecessor when the chain shows the other patch that took its place', async () => {
    const outcome = new UnpublishedWriteOutcome('stale-predecessor', OTHER_COMMIT);

    expect(said(await answerOf(outcome, new ScriptedWriterChain(OTHER_COMMIT), ledgerAt('armed')))).toEqual(['unpublished:stale-predecessor', null]);
  });

  it('rejects a successor that is the attempt\'s own commit', async () => {
    const outcome = new UnpublishedWriteOutcome('stale-predecessor', OWN_COMMIT);

    expect(await refusalOf(answerOf(outcome, new ScriptedWriterChain(OWN_COMMIT), ledgerAt('armed')))).toMatchObject({ claim: 'cause' });
  });

  it.each([
    ['cancelled', 'retention-capacity-exhausted', null],
    ['cancelled', 'write-outcome-too-large', null],
    ['cancelled', 'retention-refused-frontier-limit', 'unpublished:retention-refused-frontier-limit'],
    ['cancelled', 'forged-cause', null],
    ['never reserved', 'attempt-cancelled', null],
  ] as const)('on custody that shows the attempt %s, rejects a cause outside the family that state allows, and answers one inside it (review F-26)', async (state, cause, answered) => {
    const ledger = state === 'cancelled' ? ledgerAt('cancelled') : ledgerAt(new CustodyRefused('not-reserved'));
    const answer = answerOf(new UnpublishedWriteOutcome(cause), new ScriptedWriterChain(PREDECESSOR), ledger);

    expect(answered === null ? await refusalOf(answer) : said(await answer)).toEqual(answered === null ? expect.objectContaining({ claim: 'cause' }) : [answered, null]);
  });

  it('rejects a stale predecessor for an attempt that custody shows was cancelled', async () => {
    const outcome = new UnpublishedWriteOutcome('stale-predecessor', OTHER_COMMIT);

    expect(await refusalOf(answerOf(outcome, new ScriptedWriterChain(OTHER_COMMIT), ledgerAt('cancelled')))).toMatchObject({ claim: 'cause' });
  });

  it('rejects an armed attempt whose own commit is on the chain: it published', async () => {
    const outcome = new UnpublishedWriteOutcome('attempt-cancelled');

    expect(await refusalOf(answerOf(outcome, new ScriptedWriterChain(OWN_COMMIT), ledgerAt('armed')))).toMatchObject({ claim: 'outcome' });
  });

  it('is indeterminate, never unpublished, when no commit is found but nothing shows it cannot publish', async () => {
    const outcome = new UnpublishedWriteOutcome('attempt-cancelled');

    expect(said(await answerOf(outcome, new ScriptedWriterChain(PREDECESSOR), ledgerAt('armed')))).toEqual(['indeterminate:retention-unavailable', null]);
  });

  it('is indeterminate while custody cannot be read', async () => {
    const outcome = new UnpublishedWriteOutcome('attempt-cancelled');

    expect(said(await answerOf(outcome, new ScriptedWriterChain(PREDECESSOR), ledgerAt(unavailable())))).toEqual(['indeterminate:retention-unavailable', null]);
  });

  it('is indeterminate while the chain cannot show the successor', async () => {
    const outcome = new UnpublishedWriteOutcome('stale-predecessor', OTHER_COMMIT);

    expect(said(await answerOf(outcome, new UnreadableWriterChain(OTHER_COMMIT), ledgerAt('armed')))).toEqual(['indeterminate:retention-unavailable', null]);
  });
});

describe('a retained outcome holds only at the attempt\'s own Coordinate (#1074 review F-11)', () => {
  it('rejects a Coordinate of another attempt', async () => {
    const coordinate = ObservationCoordinate.parse(`warp-observation:1:${OTHER_ATTEMPT}:${'a'.repeat(64)}:${'b'.repeat(64)}`);
    if (coordinate === null) {
      throw new Error('expected a Coordinate');
    }
    const outcome = new RetainedWriteOutcome({ commit: OWN_COMMIT, coordinate });

    expect(await refusalOf(answerOf(outcome, new ScriptedWriterChain(OWN_COMMIT), ledgerAt('settled')))).toMatchObject({ claim: 'attempt' });
  });
});
