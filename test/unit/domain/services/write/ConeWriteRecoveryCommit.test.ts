import { describe, expect, it, vi } from 'vitest';
import UnretainedWriteReceipt from '../../../../../src/domain/api/UnretainedWriteReceipt.ts';
import CustodyAcknowledged from '../../../../../src/domain/services/custody/CustodyAcknowledged.ts';
import CustodyRefused from '../../../../../src/domain/services/custody/CustodyRefused.ts';
import ObservationAttemptId from '../../../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationBindings from '../../../../../src/domain/services/custody/ObservationBindings.ts';
import ObservationBudget from '../../../../../src/domain/services/custody/ObservationBudget.ts';
import ObservationCustodyService from '../../../../../src/domain/services/custody/ObservationCustodyService.ts';
import ObservationDependencyClaim from '../../../../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationDigest from '../../../../../src/domain/services/custody/ObservationDigest.ts';
import ObservationPreparation from '../../../../../src/domain/services/custody/ObservationPreparation.ts';
import ObservationQuestion from '../../../../../src/domain/services/custody/ObservationQuestion.ts';
import ObservationWritePremise from '../../../../../src/domain/services/custody/ObservationWritePremise.ts';
import ConeWriteRecovery from '../../../../../src/domain/services/write/ConeWriteRecovery.ts';
import ConeWriteSettlement from '../../../../../src/domain/services/write/ConeWriteSettlement.ts';
import WriteAttemptListing from '../../../../../src/domain/services/write/WriteAttemptListing.ts';
import WriteAttemptRecord from '../../../../../src/domain/services/write/WriteAttemptRecord.ts';
import WritePublicationProbe, { type WritePublicationHistory } from '../../../../../src/domain/services/write/WritePublicationProbe.ts';
import AssetHandle from '../../../../../src/domain/storage/AssetHandle.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import ObservationCustodyCborCodec from '../../../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import codec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import type { NodeInfo } from '../../../../../src/ports/CommitPort.ts';
import { createGitCasPatchStorage } from '../../../../../src/ports/CommitMessageCodecPort.ts';
import WriteAttemptJournalPort from '../../../../../src/ports/WriteAttemptJournalPort.ts';
import { ScriptedCustody, ScriptedSupport } from '../../../../helpers/ScriptedObservationPorts.ts';

const PREDECESSOR = 'd'.repeat(40);
const OWN_COMMIT = 'c'.repeat(40);
const ATTEMPT = '1'.padStart(32, '0');

function attemptRecord(): WriteAttemptRecord {
  const writePremise = new ObservationWritePremise({ intents: new ObservationDigest('b'.repeat(64)), writerId: 'alice', predecessor: PREDECESSOR });
  return new WriteAttemptRecord({
    preparation: new ObservationPreparation(new ObservationAttemptId(ATTEMPT), new ObservationBindings({
      basis: PREDECESSOR, observer: 'writer:alice', question: new ObservationQuestion('q', 1), purpose: 'p',
      budget: new ObservationBudget({ records: 1, bytes: 1, work: 1 }), evidence: [],
      dependencies: ObservationDependencyClaim.NONE, writePremise,
    })),
    admission: 'derived', races: [], occurrences: [], savedAt: 1,
  });
}

/** Alice's chain: its tip is this attempt's own patch, right after the attempt's predecessor. */
class PublishedChain implements WritePublicationHistory {
  readRef(): Promise<string | null> {
    return Promise.resolve(OWN_COMMIT);
  }

  getNodeInfo(sha: string): Promise<NodeInfo> {
    const message = DEFAULT_COMMIT_MESSAGE_CODEC.encodePatch({
      kind: 'patch', graph: 'g', writer: 'alice', lamport: 1, schema: 2, patchHandle: new AssetHandle('asset:own-patch'),
      storage: createGitCasPatchStorage({ encrypted: false }), publicationAttempt: ATTEMPT,
    });
    return Promise.resolve({ sha, message, author: 'a', date: 'd', parents: [PREDECESSOR] });
  }

  firstParentsSince(): Promise<readonly string[]> {
    return Promise.resolve([OWN_COMMIT]);
  }
}

/** A chain no ask may read: the record already names the commit. */
class UnreadChain extends PublishedChain {
  override readRef(): Promise<string | null> {
    return Promise.reject(new Error('the chain was read, but the record already names the commit'));
  }
}

class MemoryJournal extends WriteAttemptJournalPort {
  readonly records = new Map<string, WriteAttemptRecord>();
  failSaves = false;

  constructor(record: WriteAttemptRecord) {
    super();
    this.records.set(record.attemptId.value, record);
  }

  override save(record: WriteAttemptRecord): Promise<void> {
    if (this.failSaves) {
      return Promise.reject(new Error('the record ref is locked'));
    }
    this.records.set(record.attemptId.value, record);
    return Promise.resolve();
  }

  override read(attemptId: ObservationAttemptId): Promise<WriteAttemptRecord | null> {
    return Promise.resolve(this.records.get(attemptId.value) ?? null);
  }

  override remove(attemptId: ObservationAttemptId): Promise<void> {
    this.records.delete(attemptId.value);
    return Promise.resolve();
  }

  override list(limit: number): Promise<WriteAttemptListing> {
    return Promise.resolve(new WriteAttemptListing({ records: [...this.records.values()].slice(0, limit), unsupportedRefs: [] }));
  }
}

/**
 * A ledger that holds the attempt armed and positively holds no settlement, so the record's
 * races may stand alone (#1072). It cannot read preparation evidence now, so settling stays unacknowledged.
 */
function armedUnsettledLedger(): ScriptedCustody {
  const ledger = new ScriptedCustody();
  ledger.reserved = new CustodyAcknowledged('recovered', 'armed');
  ledger.evidence.settlement = new CustodyRefused('not-settled');
  return ledger;
}

function recoveryOver(journal: MemoryJournal, chain: WritePublicationHistory): ConeWriteRecovery {
  const custody = new ObservationCustodyService({
    custody: armedUnsettledLedger(), support: new ScriptedSupport(), codec: new ObservationCustodyCborCodec(codec), crypto: new NodeCryptoAdapter(),
    attempts: { next: () => new ObservationAttemptId('9'.repeat(32)) },
  });
  return new ConeWriteRecovery({
    graph: 'g', clock: () => 1, journal, custody,
    probe: new WritePublicationProbe({ graph: 'g', history: chain, messages: DEFAULT_COMMIT_MESSAGE_CODEC }),
    settlement: new ConeWriteSettlement({ graph: 'g', custody, journal }),
  });
}

function unretained(receipt: object | null): UnretainedWriteReceipt {
  if (!(receipt instanceof UnretainedWriteReceipt)) {
    throw new Error('expected an UnretainedWriteReceipt');
  }
  return receipt;
}

describe('ConeWriteRecovery saves the commit of an unretained answer it gives (#1074)', () => {
  it('saves the commit the chain proved, marked reported, so the next ask needs no chain read', async () => {
    const journal = new MemoryJournal(attemptRecord());

    const first = unretained(await recoveryOver(journal, new PublishedChain()).reconcile('alice', ATTEMPT));

    expect([first.publication.toString(), first.attempt]).toEqual([OWN_COMMIT, ATTEMPT]);
    expect(journal.records.get(ATTEMPT)?.commit).toBe(OWN_COMMIT);
    expect(journal.records.get(ATTEMPT)?.reported).toBe(true);
    const again = unretained(await recoveryOver(journal, new UnreadChain()).reconcile('alice', ATTEMPT));
    expect([again.publication.toString(), again.attempt]).toEqual([OWN_COMMIT, ATTEMPT]);
  });

  it('does not save again a record that already holds the reported commit', async () => {
    const journal = new MemoryJournal(attemptRecord().asReported(OWN_COMMIT));
    const save = vi.spyOn(journal, 'save');

    unretained(await recoveryOver(journal, new UnreadChain()).reconcile('alice', ATTEMPT));

    expect(save).not.toHaveBeenCalled();
  });

  it('still gives the unretained answer when the commit cannot be saved', async () => {
    const journal = new MemoryJournal(attemptRecord());
    journal.failSaves = true;

    const answer = unretained(await recoveryOver(journal, new PublishedChain()).reconcile('alice', ATTEMPT));

    expect(answer.publication.toString()).toBe(OWN_COMMIT);
    expect(journal.records.get(ATTEMPT)?.commit).toBeNull();
  });

  it('does not mark a sweep finding reported: nobody holds its attempt name yet', async () => {
    const journal = new MemoryJournal(attemptRecord());

    await recoveryOver(journal, new PublishedChain()).sweep();

    expect(journal.records.get(ATTEMPT)?.reported).toBe(false);
  });
});
