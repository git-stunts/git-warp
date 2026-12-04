import { describe, expect, it, vi } from 'vitest';
import UnretainedWriteReceipt from '../../../../../src/domain/api/UnretainedWriteReceipt.ts';
import UnpublishedWriteReceipt from '../../../../../src/domain/api/UnpublishedWriteReceipt.ts';
import IndeterminateWriteReceipt from '../../../../../src/domain/api/IndeterminateWriteReceipt.ts';
import WriteOccurrence from '../../../../../src/domain/api/WriteOccurrence.ts';
import CustodyEvidence from '../../../../../src/domain/services/custody/CustodyEvidence.ts';
import ObservationCustodyPage from '../../../../../src/domain/services/custody/ObservationCustodyPage.ts';
import ObservationCustodyRoots from '../../../../../src/domain/services/custody/ObservationCustodyRoots.ts';
import PersistenceError from '../../../../../src/domain/errors/PersistenceError.ts';
import ObservationCoordinate from '../../../../../src/domain/services/custody/ObservationCoordinate.ts';
import type { FinalWriteOutcome } from '../../../../../src/domain/services/write/FinalizedWriteAttempt.ts';
import RetainedWriteOutcome from '../../../../../src/domain/services/write/RetainedWriteOutcome.ts';
import UnpublishedWriteOutcome from '../../../../../src/domain/services/write/UnpublishedWriteOutcome.ts';
import UnretainedWriteOutcome from '../../../../../src/domain/services/write/UnretainedWriteOutcome.ts';
import CustodyAcknowledged from '../../../../../src/domain/services/custody/CustodyAcknowledged.ts';
import CustodyIndeterminate from '../../../../../src/domain/services/custody/CustodyIndeterminate.ts';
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
import WriteAttemptRecord from '../../../../../src/domain/services/write/WriteAttemptRecord.ts';
import WritePublicationProbe, { type WritePublicationHistory } from '../../../../../src/domain/services/write/WritePublicationProbe.ts';
import AssetHandle from '../../../../../src/domain/storage/AssetHandle.ts';
import NodeCryptoAdapter from '../../../../../src/infrastructure/adapters/NodeCryptoAdapter.ts';
import ObservationCustodyCborCodec from '../../../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from '../../../../../src/infrastructure/adapters/TrailerCommitMessageCodecAdapter.ts';
import codec from '../../../../../src/infrastructure/codecs/CborCodec.ts';
import type { NodeInfo } from '../../../../../src/ports/CommitPort.ts';
import { createGitCasPatchStorage } from '../../../../../src/ports/CommitMessageCodecPort.ts';
import MemoryWriteAttemptJournal from '../../../../helpers/MemoryWriteAttemptJournal.ts';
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

  /** Only the tip and its predecessor are on this chain. */
  isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    return Promise.resolve(descendant === OWN_COMMIT && (ancestor === OWN_COMMIT || ancestor === PREDECESSOR));
  }
}

/** A chain no read reaches now, as a failed git process leaves it: a typed read failure, not evidence. */
class UnreadChain extends PublishedChain {
  override readRef(): Promise<string | null> {
    return Promise.reject(new PersistenceError('the writer ref could not be read', PersistenceError.E_REF_IO));
  }
}

/** Alice's published chain, which no ask walks: a commit the record names is checked in a few reads, however deep the chain (#1074 review F-25). */
class UnwalkedChain extends PublishedChain {
  override firstParentsSince(): Promise<readonly string[]> {
    return Promise.reject(new PersistenceError('the chain was walked, but the record already names the commit', PersistenceError.E_REF_IO));
  }
}

/** Alice's published chain, whose commit read meets a defect: a defect is not unavailable evidence (#1074 review F-39). */
class DefectiveChain extends PublishedChain {
  override getNodeInfo(): Promise<NodeInfo> {
    return Promise.reject(new TypeError('a defect in the commit read'));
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

/** A ledger whose reads fail for a while, as a held lock or a failed git process leaves it. */
function unavailableLedger(): ScriptedCustody {
  const ledger = new ScriptedCustody();
  ledger.reserved = new CustodyIndeterminate(new Error('custody ledger read failed'));
  return ledger;
}

/** A ledger that holds the attempt armed, whose settlement evidence cannot be read now. */
function armedUnreadLedger(): ScriptedCustody {
  const ledger = new ScriptedCustody();
  ledger.reserved = new CustodyAcknowledged('recovered', 'armed');
  ledger.evidence.settlement = new CustodyIndeterminate(new Error('settlement evidence read failed'));
  return ledger;
}

/** Alice's published chain, read while another Warp's sweep finalizes the same attempt (#1274 review). */
class SweptMeanwhileChain extends PublishedChain {
  readonly #journal: MemoryWriteAttemptJournal;

  constructor(journal: MemoryWriteAttemptJournal) {
    super();
    this.#journal = journal;
  }

  override async readRef(): Promise<string | null> {
    await this.#journal.finalize(attemptRecord(), new UnpublishedWriteOutcome('swept elsewhere'));
    return await super.readRef();
  }
}

/** Alice's chain still ends at the attempt's predecessor: nothing published. */
class UnmovedChain extends PublishedChain {
  override readRef(): Promise<string | null> {
    return Promise.resolve(PREDECESSOR);
  }
}

/** Alice's chain, whose tip names another attempt: a record that names this commit was altered. */
class ForeignChain extends PublishedChain {
  override getNodeInfo(sha: string): Promise<NodeInfo> {
    const message = DEFAULT_COMMIT_MESSAGE_CODEC.encodePatch({
      kind: 'patch', graph: 'g', writer: 'alice', lamport: 1, schema: 2, patchHandle: new AssetHandle('asset:other-patch'),
      storage: createGitCasPatchStorage({ encrypted: false }), publicationAttempt: 'f'.repeat(32),
    });
    return Promise.resolve({ sha, message, author: 'a', date: 'd', parents: [PREDECESSOR] });
  }
}

function recoveryOver(journal: MemoryWriteAttemptJournal, chain: WritePublicationHistory, ledger: ScriptedCustody = armedUnsettledLedger()): ConeWriteRecovery {
  const custody = new ObservationCustodyService({
    custody: ledger, support: new ScriptedSupport(), codec: new ObservationCustodyCborCodec(codec), crypto: new NodeCryptoAdapter(),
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
  it('saves the commit the chain proved, marked reported, so the next ask checks it without walking the chain', async () => {
    const journal = new MemoryWriteAttemptJournal([attemptRecord()]);

    const first = unretained(await recoveryOver(journal, new PublishedChain()).reconcile('alice', ATTEMPT));

    expect([first.publication.toString(), first.attempt]).toEqual([OWN_COMMIT, ATTEMPT]);
    expect(journal.records.get(ATTEMPT)?.commit).toBe(OWN_COMMIT);
    expect(journal.records.get(ATTEMPT)?.reported).toBe(true);
    const again = unretained(await recoveryOver(journal, new UnwalkedChain()).reconcile('alice', ATTEMPT));
    expect([again.publication.toString(), again.attempt]).toEqual([OWN_COMMIT, ATTEMPT]);
  });

  it('does not save again a record that already holds the reported commit', async () => {
    const journal = new MemoryWriteAttemptJournal([attemptRecord().asReported(OWN_COMMIT)]);
    const save = vi.spyOn(journal, 'save');
    const mark = vi.spyOn(journal, 'markReported');

    unretained(await recoveryOver(journal, new UnwalkedChain()).reconcile('alice', ATTEMPT));

    expect(save).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
  });

  it('never saves again a record that a concurrent sweep finalized after this ask read it', async () => {
    const journal = new MemoryWriteAttemptJournal([attemptRecord()]);
    const save = vi.spyOn(journal, 'save');

    const answer = unretained(await recoveryOver(journal, new SweptMeanwhileChain(journal)).reconcile('alice', ATTEMPT));

    expect(answer.attempt).toBe(ATTEMPT);
    expect(save).not.toHaveBeenCalled();
    expect(journal.records.has(ATTEMPT)).toBe(false);
    expect(journal.finalized.get(ATTEMPT)?.outcome).toEqual(new UnpublishedWriteOutcome('swept elsewhere'));
  });

  it('still gives the unretained answer when the commit cannot be saved', async () => {
    const journal = new MemoryWriteAttemptJournal([attemptRecord()]);
    journal.failSaves = true;

    const answer = unretained(await recoveryOver(journal, new PublishedChain()).reconcile('alice', ATTEMPT));

    expect(answer.publication.toString()).toBe(OWN_COMMIT);
    expect(journal.records.get(ATTEMPT)?.commit).toBeNull();
  });

  it('does not mark a sweep finding reported: nobody holds its attempt name yet', async () => {
    const journal = new MemoryWriteAttemptJournal([attemptRecord()]);

    await recoveryOver(journal, new PublishedChain()).sweep();

    expect(journal.records.get(ATTEMPT)?.reported).toBe(false);
  });
});

function indeterminate(receipt: object | null): IndeterminateWriteReceipt {
  if (!(receipt instanceof IndeterminateWriteReceipt)) {
    throw new Error('expected an IndeterminateWriteReceipt');
  }
  return receipt;
}

/** What an indeterminate answer claims: its requirement, its verified commit, and whether it carries any races. */
function claims(receipt: IndeterminateWriteReceipt): readonly [string, string | null, boolean] {
  return [receipt.requirement, receipt.publication?.toString() ?? null, 'outcome' in receipt];
}

describe('ConeWriteRecovery reports a verified commit when custody cannot answer (#1074, decision B)', () => {
  it('names the commit the chain verifies when custody cannot resume, with no races', async () => {
    const journal = new MemoryWriteAttemptJournal([attemptRecord()]);

    const answer = indeterminate(await recoveryOver(journal, new PublishedChain(), unavailableLedger()).reconcile('alice', ATTEMPT));

    expect(claims(answer)).toEqual(['retention-unavailable', OWN_COMMIT, false]);
  });

  it('names the commit a record saved only after the chain verifies it again', async () => {
    const journal = new MemoryWriteAttemptJournal([attemptRecord().asReported(OWN_COMMIT)]);

    const answer = indeterminate(await recoveryOver(journal, new PublishedChain(), armedUnreadLedger()).reconcile('alice', ATTEMPT));

    expect(claims(answer)).toEqual(['retention-unavailable', OWN_COMMIT, false]);
  });

  it('does not trust an altered record: a commit the chain does not verify is not reported', async () => {
    const journal = new MemoryWriteAttemptJournal([attemptRecord().asReported(OWN_COMMIT)]);

    const answer = indeterminate(await recoveryOver(journal, new ForeignChain(), armedUnreadLedger()).reconcile('alice', ATTEMPT));

    expect(claims(answer)).toEqual(['retention-unavailable', null, false]);
  });

  it('reports no commit when nothing verifies one', async () => {
    const journal = new MemoryWriteAttemptJournal([attemptRecord()]);

    const answer = indeterminate(await recoveryOver(journal, new UnmovedChain(), unavailableLedger()).reconcile('alice', ATTEMPT));

    expect(claims(answer)).toEqual(['retention-unavailable', null, false]);
  });

  it('keeps the record pending, so a later ask recovers the settlement once custody answers', async () => {
    const journal = new MemoryWriteAttemptJournal([attemptRecord()]);
    indeterminate(await recoveryOver(journal, new PublishedChain(), unavailableLedger()).reconcile('alice', ATTEMPT));

    const later = unretained(await recoveryOver(journal, new PublishedChain()).reconcile('alice', ATTEMPT));

    expect([later.publication.toString(), later.attempt]).toEqual([OWN_COMMIT, ATTEMPT]);
  });
});

/** A journal that holds only the attempt's finalized outcome, as after a sweep or an earlier final answer. */
async function finalizedWith(outcome: FinalWriteOutcome): Promise<MemoryWriteAttemptJournal> {
  const journal = new MemoryWriteAttemptJournal([attemptRecord()]);
  await journal.finalize(attemptRecord(), outcome);
  return journal;
}

describe('ConeWriteRecovery answers a finalized outcome on every ask (#1074, 2026-12-02 ruling)', () => {
  it('rebuilds the same unpublished receipt each time, with the repair hints of its cause, once custody shows it was never reserved (review F-11)', async () => {
    const journal = await finalizedWith(new UnpublishedWriteOutcome('retention-capacity-exhausted'));
    const ledger = new ScriptedCustody();
    ledger.inspected = new CustodyRefused('not-reserved');
    const recovery = recoveryOver(journal, new UnreadChain(), ledger);

    const first = await recovery.reconcile('alice', ATTEMPT);
    const again = await recovery.reconcile('alice', ATTEMPT);

    expect(first).toBeInstanceOf(UnpublishedWriteReceipt);
    expect(again).toEqual(first);
    expect(first instanceof UnpublishedWriteReceipt ? [first.cause, first.repairHints.map(({ code }) => code)] : null)
      .toEqual(['retention-capacity-exhausted', ['retention_capacity_exhausted']]);
    expect(journal.finalized.get(ATTEMPT)?.sequence).toBe(1);
  });

  it('rebuilds the same final unretained receipt each time, naming no attempt, once the chain and custody establish it (review F-11)', async () => {
    // Over custody's 4 MiB page, so settling its core gives this reason again (review F-26).
    const { preparation, admission, races, savedAt } = attemptRecord();
    const large = new WriteAttemptRecord({ preparation, admission, races, savedAt, occurrences: [new WriteOccurrence(0, 'x'.repeat(4_300_000))] });
    const journal = new MemoryWriteAttemptJournal();
    await journal.finalize(large, new UnretainedWriteOutcome({ commit: OWN_COMMIT, retention: 'evidence-too-large' }));
    const ledger = armedUnsettledLedger();
    ledger.evidence.preparation = new CustodyEvidence('armed', new ObservationCustodyPage(Uint8Array.of(1), new ObservationCustodyRoots([], [])));
    const recovery = recoveryOver(journal, new PublishedChain(), ledger);

    const first = unretained(await recovery.reconcile('alice', ATTEMPT));

    expect([first.retention, first.attempt, first.publication.toString()]).toEqual(['evidence-too-large', null, OWN_COMMIT]);
    expect(await recovery.reconcile('alice', ATTEMPT)).toEqual(first);
  });

  it('answers indeterminate for a retained outcome while custody cannot show the Coordinate, and keeps the outcome', async () => {
    const coordinate = ObservationCoordinate.parse(`warp-observation:1:${ATTEMPT}:${'a'.repeat(64)}:${'b'.repeat(64)}`);
    if (coordinate === null) {
      throw new Error('expected a Coordinate');
    }
    const journal = await finalizedWith(new RetainedWriteOutcome({ commit: OWN_COMMIT, coordinate }));

    const answer = indeterminate(await recoveryOver(journal, new PublishedChain(), unavailableLedger()).reconcile('alice', ATTEMPT));

    expect(claims(answer)).toEqual(['retention-unavailable', OWN_COMMIT, false]);
    expect(journal.finalized.has(ATTEMPT)).toBe(true);
  });

  it('answers another writer null, and lists the attempt only for its own writer', async () => {
    const journal = await finalizedWith(new UnpublishedWriteOutcome('stale-predecessor'));
    const recovery = recoveryOver(journal, new UnreadChain(), unavailableLedger());

    expect(await recovery.reconcile('bob', ATTEMPT)).toBeNull();
    expect(await recovery.attempts('bob')).toEqual([]);
    expect(await recovery.attempts('alice')).toEqual([ATTEMPT]);
  });

  it('has a sweep remove a pending record whose attempt is already finalized, once the evidence establishes the outcome', async () => {
    const journal = await finalizedWith(new UnpublishedWriteOutcome('retention-capacity-exhausted'));
    journal.records.set(ATTEMPT, attemptRecord());
    const ledger = new ScriptedCustody();
    ledger.inspected = new CustodyRefused('not-reserved');

    await recoveryOver(journal, new UnreadChain(), ledger).sweep();

    expect(journal.records.has(ATTEMPT)).toBe(false);
    expect(journal.finalized.get(ATTEMPT)?.sequence).toBe(1);
  });

  it.each([
    ['the evidence cannot be read', new UnpublishedWriteOutcome('stale-predecessor'), unavailableLedger],
    ['custody contradicts its cause', new UnpublishedWriteOutcome('stale-predecessor'), (): ScriptedCustody => { const ledger = new ScriptedCustody(); ledger.inspected = new CustodyRefused('not-reserved'); return ledger; }],
  ])('has a sweep keep a pending record whose finalized outcome is not established when %s (#1074 review F-26)', async (_label, outcome, ledgerOf) => {
    const journal = await finalizedWith(outcome);
    journal.records.set(ATTEMPT, attemptRecord());

    await recoveryOver(journal, new UnreadChain(), ledgerOf()).sweep();

    expect(journal.records.has(ATTEMPT)).toBe(true);
    expect(journal.finalized.get(ATTEMPT)?.sequence).toBe(1);
  });
});

/**
 * Another Warp's sweep finalizes the attempt between this ask's two reads, in the journal's own
 * order: the ledger swap first, then the pending record goes (#1074 review F-1).
 */
class FinalizedBetweenReads extends MemoryWriteAttemptJournal {
  #raced = false;

  override async read(attemptId: ObservationAttemptId): Promise<WriteAttemptRecord | null> {
    if (!this.#raced) {
      this.#raced = true;
      await this.finalize(attemptRecord(), new UnpublishedWriteOutcome('stale-predecessor'));
    }
    return await super.read(attemptId);
  }
}

describe('ConeWriteRecovery against a finalization between its reads (#1074 review F-1)', () => {
  it('answers from the finalized outcome, never null, when the pending record goes after the ledger read: indeterminate while its evidence cannot be read', async () => {
    const journal = new FinalizedBetweenReads([attemptRecord()]);

    const first = await recoveryOver(journal, new UnreadChain(), unavailableLedger()).reconcile('alice', ATTEMPT);

    expect(journal.records.has(ATTEMPT)).toBe(false);
    expect(claims(indeterminate(first))).toEqual(['retention-unavailable', null, false]);
    expect(await recoveryOver(journal, new UnreadChain(), unavailableLedger()).reconcile('alice', ATTEMPT)).toEqual(first);
  });
});

describe('ConeWriteRecovery keeps the chain-verified commit on a settlement conflict (#1074 review F-6, decision B)', () => {
  it('names the commit the chain verified when a settlement landed since custody reported none', async () => {
    const journal = new MemoryWriteAttemptJournal([attemptRecord()]);
    const attempted = vi.spyOn(ConeWriteSettlement.prototype, 'attempted').mockResolvedValue('settlement-conflict');

    const answer = indeterminate(await recoveryOver(journal, new PublishedChain()).reconcile('alice', ATTEMPT));

    attempted.mockRestore();
    expect(claims(answer)).toEqual(['retention-unavailable', OWN_COMMIT, false]);
    expect(journal.records.has(ATTEMPT)).toBe(true);
  });

  it('names a commit the record saved only once the chain verifies it', async () => {
    const journal = new MemoryWriteAttemptJournal([attemptRecord().asReported(OWN_COMMIT)]);
    const attempted = vi.spyOn(ConeWriteSettlement.prototype, 'attempted').mockResolvedValue('settlement-conflict');

    const verified = indeterminate(await recoveryOver(journal, new PublishedChain()).reconcile('alice', ATTEMPT));
    const altered = indeterminate(await recoveryOver(journal, new ForeignChain()).reconcile('alice', ATTEMPT));

    attempted.mockRestore();
    expect(claims(verified)).toEqual(['retention-unavailable', OWN_COMMIT, false]);
    expect(claims(altered)).toEqual(['retention-unavailable', null, false]);
  });
});

describe('ConeWriteRecovery settles custody with a commit the record names only once the chain verifies it (#1074 review F-25, decision B)', () => {
  /** The reconcile answer, and the commits custody was asked to settle with on the way. */
  async function reconciled(chain: WritePublicationHistory): Promise<{ readonly answer: object | null; readonly settledWith: readonly string[]; readonly journal: MemoryWriteAttemptJournal }> {
    const journal = new MemoryWriteAttemptJournal([attemptRecord().asReported(OWN_COMMIT)]);
    const attempted = vi.spyOn(ConeWriteSettlement.prototype, 'attempted');
    try {
      const answer = await recoveryOver(journal, chain).reconcile('alice', ATTEMPT).catch((error: unknown) => (error instanceof Error ? error : null));
      return { answer, settledWith: attempted.mock.calls.map(([published]) => published.commit), journal };
    } finally {
      attempted.mockRestore();
    }
  }

  it('settles with the commit once the chain establishes it as this attempt\'s own', async () => {
    const { answer, settledWith } = await reconciled(new UnwalkedChain());

    expect(settledWith).toEqual([OWN_COMMIT]);
    expect([unretained(answer).publication.toString(), unretained(answer).attempt]).toEqual([OWN_COMMIT, ATTEMPT]);
  });

  it('never settles with a commit the chain contradicts: indeterminate, naming no commit, and the record stays', async () => {
    const { answer, settledWith, journal } = await reconciled(new ForeignChain());

    expect(settledWith).toEqual([]);
    expect(claims(indeterminate(answer))).toEqual(['retention-unavailable', null, false]);
    expect(journal.records.get(ATTEMPT)?.commit).toBe(OWN_COMMIT);
    expect(journal.finalized.has(ATTEMPT)).toBe(false);
  });

  it('never settles while the chain cannot be read: indeterminate, naming no commit, and the record stays', async () => {
    const { answer, settledWith, journal } = await reconciled(new UnreadChain());

    expect(settledWith).toEqual([]);
    expect(claims(indeterminate(answer))).toEqual(['retention-unavailable', null, false]);
    expect(journal.records.has(ATTEMPT)).toBe(true);
  });

  it('rejects a defect met while checking the commit, rather than calling the evidence unavailable (review F-39)', async () => {
    const { answer, settledWith, journal } = await reconciled(new DefectiveChain());

    expect(settledWith).toEqual([]);
    expect(answer).toBeInstanceOf(TypeError);
    expect(journal.records.has(ATTEMPT)).toBe(true);
  });
});
