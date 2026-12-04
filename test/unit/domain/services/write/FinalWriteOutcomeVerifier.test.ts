import { describe, expect, it } from 'vitest';
import RetainedWriteReceipt from '../../../../../src/domain/api/RetainedWriteReceipt.ts';
import RetainedWriteCoreMismatchError from '../../../../../src/domain/errors/RetainedWriteCoreMismatchError.ts';
import WriteOutcomeEvidenceMismatchError from '../../../../../src/domain/errors/WriteOutcomeEvidenceMismatchError.ts';
import type { CustodyPhase } from '../../../../../src/domain/services/custody/CustodyVocabulary.ts';
import ObservationAttemptId from '../../../../../src/domain/services/custody/ObservationAttemptId.ts';
import type ObservationBindings from '../../../../../src/domain/services/custody/ObservationBindings.ts';
import ObservationCoordinate from '../../../../../src/domain/services/custody/ObservationCoordinate.ts';
import ObservationCustodyIdentity from '../../../../../src/domain/services/custody/ObservationCustodyIdentity.ts';
import ObservationCustodyService from '../../../../../src/domain/services/custody/ObservationCustodyService.ts';
import ObservationDigest from '../../../../../src/domain/services/custody/ObservationDigest.ts';
import ObservationIndeterminate from '../../../../../src/domain/services/custody/ObservationIndeterminate.ts';
import ObservationPublicationEvidence from '../../../../../src/domain/services/custody/ObservationPublicationEvidence.ts';
import ObservationPublicationFailed from '../../../../../src/domain/services/custody/ObservationPublicationFailed.ts';
import type ObservationReceiptCore from '../../../../../src/domain/services/custody/ObservationReceiptCore.ts';
import ObservationRecord from '../../../../../src/domain/services/custody/ObservationRecord.ts';
import ObservationRefused from '../../../../../src/domain/services/custody/ObservationRefused.ts';
import ObservationUnavailable from '../../../../../src/domain/services/custody/ObservationUnavailable.ts';
import ResolvedObservation from '../../../../../src/domain/services/custody/ResolvedObservation.ts';
import RetainedObservation from '../../../../../src/domain/services/custody/RetainedObservation.ts';
import ConeWriteRecovery from '../../../../../src/domain/services/write/ConeWriteRecovery.ts';
import ConeWriteSettlement from '../../../../../src/domain/services/write/ConeWriteSettlement.ts';
import FinalWriteOutcomeVerifier from '../../../../../src/domain/services/write/FinalWriteOutcomeVerifier.ts';
import RetainedWriteOutcome from '../../../../../src/domain/services/write/RetainedWriteOutcome.ts';
import UnpublishedWriteOutcome from '../../../../../src/domain/services/write/UnpublishedWriteOutcome.ts';
import type { ObservationUnretainableReason } from '../../../../../src/domain/services/custody/ObservationSettlementDraft.ts';
import UnretainedWriteOutcome, { type FinalUnretainedReason } from '../../../../../src/domain/services/write/UnretainedWriteOutcome.ts';
import WriteOutcomeEvidence from '../../../../../src/domain/services/write/WriteOutcomeEvidence.ts';
import WritePublicationProbe from '../../../../../src/domain/services/write/WritePublicationProbe.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import ObservationCustodyCborCodec from '../../../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import codec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import MemoryWriteAttemptJournal from '../../../../helpers/MemoryWriteAttemptJournal.ts';
import { ScriptedCustody, ScriptedSupport } from '../../../../helpers/ScriptedObservationPorts.ts';
import ScriptedWriterChain, { ATTEMPT, OTHER_COMMIT, OWN_COMMIT, PREDECESSOR, UnreadableWriterChain, chainedAttemptRecord } from '../../../../helpers/ScriptedWriterChain.ts';

/**
 * #1074 review F-11: the verifier's answers for each kind of custody evidence, including the
 * settled evidence that only a real custody store gives end to end.
 */
const DIGEST = new ObservationDigest('a'.repeat(64));
const IDENTITY = new ObservationCustodyIdentity(new ObservationAttemptId(ATTEMPT), DIGEST);
const COORDINATE = new ObservationCoordinate({ attemptId: new ObservationAttemptId(ATTEMPT), binding: DIGEST, record: DIGEST });

type Recovered = RetainedObservation | ObservationPublicationFailed | ObservationRefused | ObservationIndeterminate;
type Resolved = Awaited<ReturnType<ObservationCustodyService['resolve']>>;

/** Custody whose answers are scripted, so each kind of evidence can be given directly. */
class ScriptedEvidence extends ObservationCustodyService {
  phase: CustodyPhase | ObservationRefused | ObservationIndeterminate = 'armed';
  recovered: Recovered = new ObservationRefused('not-settled');
  resolved: Resolved = new ObservationUnavailable('evidence-unreadable');
  holds = false;
  unretainableAs: ObservationUnretainableReason | null | ObservationRefused | ObservationIndeterminate = 'evidence-too-large';

  constructor() {
    super({
      custody: new ScriptedCustody(), support: new ScriptedSupport(), codec: new ObservationCustodyCborCodec(codec), crypto: new NodeCryptoAdapter(),
      attempts: { next: () => new ObservationAttemptId('9'.repeat(32)) },
    });
  }

  override identityOf(_attemptId: ObservationAttemptId, _bindings: ObservationBindings): Promise<ObservationCustodyIdentity> {
    return Promise.resolve(IDENTITY);
  }

  override phaseOf(): Promise<CustodyPhase | ObservationRefused | ObservationIndeterminate> {
    return Promise.resolve(this.phase);
  }

  override recoverCoordinate(): Promise<Recovered> {
    return Promise.resolve(this.recovered);
  }

  override resolve(): Promise<Resolved> {
    return Promise.resolve(this.resolved);
  }

  override holdsCore(_resolved: ResolvedObservation, _core: ObservationReceiptCore): boolean {
    return this.holds;
  }

  override unretainable(): Promise<ObservationUnretainableReason | null | ObservationRefused | ObservationIndeterminate> {
    return Promise.resolve(this.unretainableAs);
  }
}

/** A chain whose ref read fails with a defect, not with a typed host failure. */
class DefectiveWriterChain extends ScriptedWriterChain {
  readonly #defect: TypeError;

  constructor(tip: string, defect: TypeError) {
    super(tip);
    this.#defect = defect;
  }

  override readRef(): Promise<string | null> {
    return Promise.reject(this.#defect);
  }
}

function retainedObservation(): RetainedObservation {
  return new RetainedObservation(COORDINATE, Uint8Array.of(1));
}

function resolvedAt(commit: string): ResolvedObservation {
  return new ResolvedObservation({
    preparation: chainedAttemptRecord().preparation,
    record: new ObservationRecord({ preparation: DIGEST, support: DIGEST, core: DIGEST, publication: new ObservationPublicationEvidence('alice', commit) }),
    core: Uint8Array.of(1),
  });
}

function verifierOver(custody: ScriptedEvidence, tip = OWN_COMMIT): FinalWriteOutcomeVerifier {
  return new FinalWriteOutcomeVerifier({ graph: 'g', custody, probe: new WritePublicationProbe({ graph: 'g', history: new ScriptedWriterChain(tip), messages: DEFAULT_COMMIT_MESSAGE_CODEC }) });
}

async function refusalOf(answer: Promise<unknown>): Promise<unknown> {
  return await answer.then(() => null, (error: unknown) => error);
}

const unretained = (retention: FinalUnretainedReason): UnretainedWriteOutcome => new UnretainedWriteOutcome({ commit: OWN_COMMIT, retention });

describe('the verifier on custody that holds a settlement (#1074 review F-11)', () => {
  it('refuses an unretained outcome for evidence too large when custody retained a core', async () => {
    const custody = new ScriptedEvidence();
    custody.recovered = retainedObservation();

    expect(await refusalOf(verifierOver(custody).unretained(chainedAttemptRecord(), unretained('evidence-too-large')))).toMatchObject({ claim: 'outcome' });
  });

  it('never establishes a settlement conflict: custody\'s other core leaves it open, naming the verified commit, and this record\'s own core contradicts it (#1074 review F-27(1))', async () => {
    const custody = new ScriptedEvidence();
    custody.recovered = retainedObservation();
    custody.resolved = resolvedAt(OTHER_COMMIT);

    // The ledger entry's races are unverified, so a core that differs from what it rebuilds cannot establish the conflict.
    expect(await verifierOver(custody).unretained(chainedAttemptRecord(), unretained('settlement-conflict'))).toEqual(WriteOutcomeEvidence.unavailable(OWN_COMMIT));
    custody.holds = true;
    expect(await refusalOf(verifierOver(custody).unretained(chainedAttemptRecord(), unretained('settlement-conflict')))).toMatchObject({ claim: 'outcome' });
  });

  it('leaves a settlement conflict open, naming the verified commit, while custody cannot resolve its core', async () => {
    const custody = new ScriptedEvidence();
    custody.recovered = retainedObservation();

    expect(await verifierOver(custody).unretained(chainedAttemptRecord(), unretained('settlement-conflict'))).toEqual(WriteOutcomeEvidence.unavailable(OWN_COMMIT));
  });

  it('refuses an unretained outcome when custody settled a failed publication', async () => {
    const custody = new ScriptedEvidence();
    custody.recovered = new ObservationPublicationFailed(IDENTITY);

    expect(await refusalOf(verifierOver(custody).unretained(chainedAttemptRecord(), unretained('evidence-too-large')))).toMatchObject({ claim: 'outcome' });
  });

  it('establishes a stale predecessor that custody settled as a failed publication, and refuses another cause for it', async () => {
    const custody = new ScriptedEvidence();
    custody.phase = 'settled';
    custody.recovered = new ObservationPublicationFailed(IDENTITY);

    expect(await verifierOver(custody, PREDECESSOR).unpublished(chainedAttemptRecord(), new UnpublishedWriteOutcome('stale-predecessor'))).toBe(WriteOutcomeEvidence.ESTABLISHED);
    expect(await refusalOf(verifierOver(custody, PREDECESSOR).unpublished(chainedAttemptRecord(), new UnpublishedWriteOutcome('attempt-cancelled')))).toMatchObject({ claim: 'cause' });
  });

  it('refuses an unpublished outcome for a settlement that retained a core', async () => {
    const custody = new ScriptedEvidence();
    custody.phase = 'settled';
    custody.recovered = retainedObservation();

    const refused = await refusalOf(verifierOver(custody).unpublished(chainedAttemptRecord(), new UnpublishedWriteOutcome('stale-predecessor')));

    expect(refused).toBeInstanceOf(WriteOutcomeEvidenceMismatchError);
    expect(refused).toMatchObject({ attempt: ATTEMPT, claim: 'outcome' });
  });

  it('leaves an unpublished outcome open while a settled attempt\'s evidence cannot be read', async () => {
    const custody = new ScriptedEvidence();
    custody.phase = 'settled';
    custody.recovered = new ObservationIndeterminate('settlement', new Error('gone'));

    expect(await verifierOver(custody, PREDECESSOR).unpublished(chainedAttemptRecord(), new UnpublishedWriteOutcome('stale-predecessor'))).toEqual(WriteOutcomeEvidence.unavailable(null));
  });

  it('leaves an armed stale predecessor that names no successor open: not finding a commit proves nothing', async () => {
    expect(await verifierOver(new ScriptedEvidence(), PREDECESSOR).unpublished(chainedAttemptRecord(), new UnpublishedWriteOutcome('stale-predecessor'))).toEqual(WriteOutcomeEvidence.unavailable(null));
  });
});

describe('a retained outcome names the commit custody retained (#1074 review F-11)', () => {
  it('refuses a retained outcome whose commit is not the one custody retained', async () => {
    const custody = new ScriptedEvidence();
    custody.resolved = resolvedAt(OTHER_COMMIT);
    custody.holds = true;
    const journal = new MemoryWriteAttemptJournal();
    await journal.finalize(chainedAttemptRecord(), new RetainedWriteOutcome({ commit: OWN_COMMIT, coordinate: COORDINATE }));
    const recovery = new ConeWriteRecovery({
      graph: 'g', clock: () => 1, journal, custody,
      probe: new WritePublicationProbe({ graph: 'g', history: new ScriptedWriterChain(OWN_COMMIT), messages: DEFAULT_COMMIT_MESSAGE_CODEC }),
      settlement: new ConeWriteSettlement({ graph: 'g', custody, journal }),
    });

    expect(await refusalOf(recovery.reconcile('alice', ATTEMPT))).toMatchObject({ claim: 'commit' });
    custody.resolved = resolvedAt(OWN_COMMIT);
    expect(await recovery.reconcile('alice', ATTEMPT)).toBeInstanceOf(RetainedWriteReceipt);
  });

  it('refuses a kept retained outcome whose record does not rebuild the core custody retained, and keeps the record', async () => {
    const custody = new ScriptedEvidence();
    custody.resolved = resolvedAt(OWN_COMMIT);
    const journal = new MemoryWriteAttemptJournal();
    await journal.finalize(chainedAttemptRecord(), new RetainedWriteOutcome({ commit: OWN_COMMIT, coordinate: COORDINATE }));
    const recovery = new ConeWriteRecovery({
      graph: 'g', clock: () => 1, journal, custody,
      probe: new WritePublicationProbe({ graph: 'g', history: new ScriptedWriterChain(OWN_COMMIT), messages: DEFAULT_COMMIT_MESSAGE_CODEC }),
      settlement: new ConeWriteSettlement({ graph: 'g', custody, journal }),
    });

    const refused = await refusalOf(recovery.reconcile('alice', ATTEMPT));

    expect(refused).toBeInstanceOf(RetainedWriteCoreMismatchError);
    expect(refused).toMatchObject({ attempt: ATTEMPT });
    expect(journal.finalized.has(ATTEMPT)).toBe(true);
  });
});

describe('the verifier on a chain it cannot read (#1074 review F-39)', () => {
  it('leaves an unpublished outcome open when the host fails the chain read with a typed failure', async () => {
    const verifier = new FinalWriteOutcomeVerifier({
      graph: 'g', custody: new ScriptedEvidence(),
      probe: new WritePublicationProbe({ graph: 'g', history: new UnreadableWriterChain(OWN_COMMIT), messages: DEFAULT_COMMIT_MESSAGE_CODEC }),
    });

    expect(await verifier.unpublished(chainedAttemptRecord(), new UnpublishedWriteOutcome('attempt-cancelled'))).toEqual(WriteOutcomeEvidence.unavailable(null));
  });

  it('rejects with the defect itself when the chain read fails with an untyped error', async () => {
    const defect = new TypeError('the chain reader is broken');
    const verifier = new FinalWriteOutcomeVerifier({
      graph: 'g', custody: new ScriptedEvidence(),
      probe: new WritePublicationProbe({ graph: 'g', history: new DefectiveWriterChain(OWN_COMMIT, defect), messages: DEFAULT_COMMIT_MESSAGE_CODEC }),
    });

    expect(await refusalOf(verifier.unpublished(chainedAttemptRecord(), new UnpublishedWriteOutcome('attempt-cancelled')))).toBe(defect);
  });
});

describe('the verifier on custody that holds no settlement (#1074 review F-26)', () => {
  it.each([['evidence-too-large'], ['evidence-undecodable']] as const)('establishes %s only when settling this record\'s core gives that reason now', async (retention) => {
    const custody = new ScriptedEvidence();
    custody.unretainableAs = retention;

    expect(await verifierOver(custody).unretained(chainedAttemptRecord(), unretained(retention))).toBe(WriteOutcomeEvidence.ESTABLISHED);
  });

  it.each([
    ['evidence-too-large', 'evidence-undecodable'],
    ['evidence-undecodable', 'evidence-too-large'],
    ['evidence-too-large', null],
    ['evidence-undecodable', null],
  ] as const)('refuses %s when settling this record\'s core gives %s', async (retention, given) => {
    const custody = new ScriptedEvidence();
    custody.unretainableAs = given;

    expect(await refusalOf(verifierOver(custody).unretained(chainedAttemptRecord(), unretained(retention)))).toMatchObject({ claim: 'cause' });
  });

  it('leaves the reason open, naming the verified commit, while the preparation evidence cannot be read', async () => {
    const custody = new ScriptedEvidence();
    custody.unretainableAs = new ObservationIndeterminate('preparation', new Error('preparation evidence read failed'));

    expect(await verifierOver(custody).unretained(chainedAttemptRecord(), unretained('evidence-too-large'))).toEqual(WriteOutcomeEvidence.unavailable(OWN_COMMIT));
  });

  it('refuses a settlement conflict where custody holds no settlement', async () => {
    expect(await refusalOf(verifierOver(new ScriptedEvidence()).unretained(chainedAttemptRecord(), unretained('settlement-conflict')))).toMatchObject({ claim: 'cause' });
  });
});

describe('the verifier on an unpublished cause custody\'s state must allow (#1074 review F-26)', () => {
  const cancelled = 'cancelled';
  const unreserved = new ObservationRefused('not-reserved');

  it.each([
    [cancelled, 'attempt-cancelled'],
    [cancelled, 'authority-changed'],
    [cancelled, 'access-denied: grant expired'],
    [cancelled, 'retention-refused-frontier-limit'],
    [unreserved, 'retention-capacity-exhausted'],
    [unreserved, 'retention-refused-policy-mismatch'],
  ] as const)('establishes, on custody %o, the cause %s of its family', async (phase, cause) => {
    const custody = new ScriptedEvidence();
    custody.phase = phase;

    expect(await verifierOver(custody).unpublished(chainedAttemptRecord(), new UnpublishedWriteOutcome(cause))).toBe(WriteOutcomeEvidence.ESTABLISHED);
  });

  it.each([
    [cancelled, 'retention-capacity-exhausted'],
    [cancelled, 'write-outcome-too-large'],
    [cancelled, 'attempt-journal-unavailable'],
    [cancelled, 'forged-cause'],
    [cancelled, 'retention-refused-'],
    [unreserved, 'attempt-cancelled'],
    [unreserved, 'access-denied: grant expired'],
    [unreserved, 'write-outcome-too-large'],
    [unreserved, 'stale-predecessor'],
  ] as const)('refuses, on custody %o, the cause %s outside its family', async (phase, cause) => {
    const custody = new ScriptedEvidence();
    custody.phase = phase;

    expect(await refusalOf(verifierOver(custody).unpublished(chainedAttemptRecord(), new UnpublishedWriteOutcome(cause)))).toMatchObject({ claim: 'cause' });
  });
});
