import { describe, expect, it } from 'vitest';
import RetainedWriteReceipt from '../../../../../src/domain/api/RetainedWriteReceipt.ts';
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
import UnretainedWriteOutcome from '../../../../../src/domain/services/write/UnretainedWriteOutcome.ts';
import WriteOutcomeEvidence from '../../../../../src/domain/services/write/WriteOutcomeEvidence.ts';
import WritePublicationProbe from '../../../../../src/domain/services/write/WritePublicationProbe.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import ObservationCustodyCborCodec from '../../../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import codec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import MemoryWriteAttemptJournal from '../../../../helpers/MemoryWriteAttemptJournal.ts';
import { ScriptedCustody, ScriptedSupport } from '../../../../helpers/ScriptedObservationPorts.ts';
import ScriptedWriterChain, { ATTEMPT, OTHER_COMMIT, OWN_COMMIT, PREDECESSOR, chainedAttemptRecord } from '../../../../helpers/ScriptedWriterChain.ts';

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

const unretained = (retention: 'evidence-too-large' | 'settlement-conflict'): UnretainedWriteOutcome => new UnretainedWriteOutcome({ commit: OWN_COMMIT, retention });

describe('the verifier on custody that holds a settlement (#1074 review F-11)', () => {
  it('refuses an unretained outcome for evidence too large when custody retained a core', async () => {
    const custody = new ScriptedEvidence();
    custody.recovered = retainedObservation();

    expect(await refusalOf(verifierOver(custody).unretained(chainedAttemptRecord(), unretained('evidence-too-large')))).toMatchObject({ claim: 'outcome' });
  });

  it('establishes a settlement conflict only when custody\'s core is not the one this record rebuilds', async () => {
    const custody = new ScriptedEvidence();
    custody.recovered = retainedObservation();
    custody.resolved = resolvedAt(OTHER_COMMIT);

    expect(await verifierOver(custody).unretained(chainedAttemptRecord(), unretained('settlement-conflict'))).toBe(WriteOutcomeEvidence.ESTABLISHED);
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
});
