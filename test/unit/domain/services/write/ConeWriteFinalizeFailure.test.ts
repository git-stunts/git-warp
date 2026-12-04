import { afterEach, describe, expect, it, vi } from 'vitest';
import IndeterminateWriteReceipt from '../../../../../src/domain/api/IndeterminateWriteReceipt.ts';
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
import UnretainedWriteOutcome from '../../../../../src/domain/services/write/UnretainedWriteOutcome.ts';
import WriteAttemptRecord from '../../../../../src/domain/services/write/WriteAttemptRecord.ts';
import WritePublicationProbe, { PUBLICATION_PROBE_WINDOW, type WritePublicationHistory } from '../../../../../src/domain/services/write/WritePublicationProbe.ts';
import AssetHandle from '../../../../../src/domain/storage/AssetHandle.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import ObservationCustodyCborCodec from '../../../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import codec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import type { NodeInfo } from '../../../../../src/ports/CommitPort.ts';
import { createGitCasPatchStorage } from '../../../../../src/ports/CommitMessageCodecPort.ts';
import MemoryWriteAttemptJournal from '../../../../helpers/MemoryWriteAttemptJournal.ts';
import { ScriptedCustody, ScriptedSupport } from '../../../../helpers/ScriptedObservationPorts.ts';

/*
 * #1074 review F-27 and F-28: a final answer whose finalization failed after publication stays
 * recoverable, and the failure is visible through the supported API with no logger at all.
 */
const PREDECESSOR = 'd'.repeat(40);
const OWN_COMMIT = 'c'.repeat(40);
const LATER_TIP = 'e'.repeat(40);
const ATTEMPT = '1'.padStart(32, '0');

afterEach(() => {
  vi.restoreAllMocks();
});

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

/** Alice's chain: the attempt's own patch follows its predecessor, and `moved` later commits follow it. */
class AliceChain implements WritePublicationHistory {
  moved = 0;

  readRef(): Promise<string | null> {
    return Promise.resolve(this.moved === 0 ? OWN_COMMIT : LATER_TIP);
  }

  getNodeInfo(sha: string): Promise<NodeInfo> {
    const message = DEFAULT_COMMIT_MESSAGE_CODEC.encodePatch({
      kind: 'patch', graph: 'g', writer: 'alice', lamport: 1, schema: 2, patchHandle: new AssetHandle('asset:own-patch'),
      storage: createGitCasPatchStorage({ encrypted: false }), publicationAttempt: ATTEMPT,
    });
    return Promise.resolve({ sha, message, author: 'a', date: 'd', parents: [PREDECESSOR] });
  }

  /** The own commit and every later one, newest first, up to `limit`. */
  firstParentsSince(range: { readonly limit: number }): Promise<readonly string[]> {
    const listed = [...Array.from({ length: this.moved }, () => LATER_TIP), OWN_COMMIT];
    return Promise.resolve(listed.slice(0, range.limit));
  }

  isAncestor(ancestor: string): Promise<boolean> {
    return Promise.resolve(ancestor === OWN_COMMIT || ancestor === PREDECESSOR);
  }
}

/** Custody holds the attempt armed and no settlement, so a settle is attempted again. */
function armedUnsettledLedger(): ScriptedCustody {
  const ledger = new ScriptedCustody();
  ledger.reserved = new CustodyAcknowledged('recovered', 'armed');
  ledger.evidence.settlement = new CustodyRefused('not-settled');
  return ledger;
}

/** A recovery with no logger: only the supported API can show a failed finalization. */
function recoveryOver(journal: MemoryWriteAttemptJournal, chain: WritePublicationHistory): ConeWriteRecovery {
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

function finalUnretained(receipt: unknown): readonly [string, string | null, string] {
  if (!(receipt instanceof UnretainedWriteReceipt)) {
    throw new TypeError(`expected an UnretainedWriteReceipt, got ${receipt instanceof IndeterminateWriteReceipt ? `indeterminate: ${receipt.requirement}` : String(receipt)}`);
  }
  return [receipt.retention, receipt.attempt, receipt.publication.toString()];
}

/** A final evidence-too-large answer whose finalization failed once: the caller holds it, and the ledger does not. */
async function failedFinalization(): Promise<{ readonly journal: MemoryWriteAttemptJournal; readonly chain: AliceChain }> {
  vi.spyOn(ConeWriteSettlement.prototype, 'attempted').mockResolvedValue('evidence-too-large');
  const journal = new MemoryWriteAttemptJournal([attemptRecord()]);
  journal.failFinalizes = 1;
  const chain = new AliceChain();
  const answer = await recoveryOver(journal, chain).reconcile('alice', ATTEMPT);
  expect(finalUnretained(answer)).toEqual(['evidence-too-large', null, OWN_COMMIT]);
  expect(journal.finalized.has(ATTEMPT)).toBe(false);
  return { journal, chain };
}

describe('a final unretained answer whose finalization failed stays recoverable (#1074 review F-27)', () => {
  it('answers the same final receipt after its writer chain moved past a probe\'s reach, and finalizes it', async () => {
    const { journal, chain } = await failedFinalization();
    chain.moved = PUBLICATION_PROBE_WINDOW + 1;

    const answer = await recoveryOver(journal, chain).reconcile('alice', ATTEMPT);

    expect(finalUnretained(answer)).toEqual(['evidence-too-large', null, OWN_COMMIT]);
    expect(journal.finalized.get(ATTEMPT)?.outcome).toEqual(new UnretainedWriteOutcome({ commit: OWN_COMMIT, retention: 'evidence-too-large' }));
    expect(journal.records.has(ATTEMPT)).toBe(false);
  });

  it('is finalized by a sweep after its writer chain moved past a probe\'s reach', async () => {
    const { journal, chain } = await failedFinalization();
    chain.moved = PUBLICATION_PROBE_WINDOW + 1;

    await recoveryOver(journal, chain).sweep();

    expect(journal.finalized.get(ATTEMPT)?.outcome).toEqual(new UnretainedWriteOutcome({ commit: OWN_COMMIT, retention: 'evidence-too-large' }));
    expect(journal.records.has(ATTEMPT)).toBe(false);
  });
});

describe('a failed finalization is visible through the supported API, with no logger (#1074 review F-28)', () => {
  it('lists the attempt as pending, and reconcile reports it until the outcome is kept', async () => {
    const { journal, chain } = await failedFinalization();
    const recovery = recoveryOver(journal, chain);

    expect(await recovery.attempts('alice')).toEqual([ATTEMPT]);
    expect((await journal.usage()).pending).toBe(1);
    expect(finalUnretained(await recovery.reconcile('alice', ATTEMPT))).toEqual(['evidence-too-large', null, OWN_COMMIT]);
    expect(journal.finalized.get(ATTEMPT)?.sequence).toBe(1);
    expect(await recovery.attempts('alice')).toEqual([ATTEMPT]);
    expect((await journal.usage()).pending).toBe(0);
  });
});
