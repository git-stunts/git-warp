import { describe, expect, it } from 'vitest';
import ObservationAttemptId from '../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationPreparation from '../../../src/domain/services/custody/ObservationPreparation.ts';
import UnpublishedWriteOutcome from '../../../src/domain/services/write/UnpublishedWriteOutcome.ts';
import WriteAttemptListing from '../../../src/domain/services/write/WriteAttemptListing.ts';
import WriteAttemptRecord from '../../../src/domain/services/write/WriteAttemptRecord.ts';
import { WRITE_OUTCOME_RECORDS } from '../../../src/domain/services/write/WriteOutcomeRetention.ts';
import InMemoryGraphAdapter from '../../helpers/InMemoryGraphAdapter.ts';
import MemoryWriteAttemptJournal from '../../helpers/MemoryWriteAttemptJournal.ts';
import { writeBindings } from '../../helpers/ObservationCustodyFixture.ts';
import ScriptedWriterChain, { OTHER_COMMIT, OWN_COMMIT, PREDECESSOR } from '../../helpers/ScriptedWriterChain.ts';
import StubbedWriteAttemptJournal from '../../helpers/StubbedWriteAttemptJournal.ts';

/** The write-outcome test doubles behave as the journal and the chain they stand for (#1074). */
function recordOf(index: number): WriteAttemptRecord {
  return new WriteAttemptRecord({
    preparation: new ObservationPreparation(new ObservationAttemptId(index.toString(16).padStart(32, '0')), writeBindings('c'.repeat(40))),
    admission: 'derived', races: [], occurrences: [], savedAt: 1,
  });
}

async function refusalOf(promise: Promise<unknown>): Promise<unknown> {
  return await promise.then(() => null, (error: unknown) => error);
}

describe('MemoryWriteAttemptJournal', () => {
  it('rejects saves and marks while its record ref is locked, and saves once it is not', async () => {
    const journal = new MemoryWriteAttemptJournal();
    journal.failSaves = true;

    expect(await refusalOf(journal.save(recordOf(1)))).toBeInstanceOf(Error);
    expect(await refusalOf(journal.markReported(recordOf(1).attemptId, null))).toBeInstanceOf(Error);
    journal.failSaves = false;
    await journal.save(recordOf(1));
    expect(await journal.read(recordOf(1).attemptId)).toEqual(recordOf(1));
  });

  it('keeps the first outcome of an attempt finalized twice', async () => {
    const journal = new MemoryWriteAttemptJournal([recordOf(1)]);
    const first = await journal.finalize(recordOf(1), new UnpublishedWriteOutcome('first'));

    expect(await journal.finalize(recordOf(1), new UnpublishedWriteOutcome('second'))).toBe(first);
  });

  it('evicts the lowest sequence past the record bound, and counts it', async () => {
    const journal = new MemoryWriteAttemptJournal();
    for (let index = 1; index <= WRITE_OUTCOME_RECORDS + 1; index += 1) {
      await journal.finalize(recordOf(index), new UnpublishedWriteOutcome('stale-predecessor'));
    }

    expect(await journal.readOutcome(recordOf(1).attemptId)).toBeNull();
    expect(await journal.usage()).toMatchObject({ pending: 0, finalized: WRITE_OUTCOME_RECORDS, evicted: 1, lastSequence: WRITE_OUTCOME_RECORDS + 1 });
  });

  it('lists the writer\'s pending attempts in attempt order, then its outcomes in finalization order, and removes a pending record', async () => {
    const journal = new MemoryWriteAttemptJournal([recordOf(3), recordOf(2)]);
    await journal.finalize(recordOf(5), new UnpublishedWriteOutcome('stale-predecessor'));
    await journal.finalize(recordOf(4), new UnpublishedWriteOutcome('stale-predecessor'));

    expect(await journal.attemptsOf('writer-1')).toEqual([2, 3, 5, 4].map((index) => recordOf(index).attemptId.value));
    expect(await journal.attemptsOf('writer-2')).toEqual([]);
    expect((await journal.list(1)).records).toHaveLength(1);
    await journal.remove(recordOf(3).attemptId);
    expect(await journal.read(recordOf(3).attemptId)).toBeNull();
  });
});

describe('InMemoryGraphAdapter tree object entries', () => {
  it('reads the empty tree as no entries', async () => {
    const history = new InMemoryGraphAdapter({ clock: { now: () => 1 } });

    expect(await history.readTreeObjectEntries(history.emptyTree)).toEqual([]);
  });
});

describe('ScriptedWriterChain ancestry', () => {
  it('holds only its tip and the predecessor as ancestors of its tip', async () => {
    const chain = new ScriptedWriterChain(OWN_COMMIT);

    expect(await Promise.all([
      chain.isAncestor(OWN_COMMIT, OWN_COMMIT), chain.isAncestor(PREDECESSOR, OWN_COMMIT),
      chain.isAncestor(OTHER_COMMIT, OWN_COMMIT), chain.isAncestor(PREDECESSOR, OTHER_COMMIT),
    ])).toEqual([true, true, false, false]);
  });

  it('lists the tip after the predecessor, and nothing from the predecessor itself', async () => {
    const chain = new ScriptedWriterChain(OWN_COMMIT);

    expect(await chain.firstParentsSince({ tip: OWN_COMMIT, stopAt: PREDECESSOR })).toEqual([OWN_COMMIT]);
    expect(await chain.firstParentsSince({ tip: PREDECESSOR, stopAt: PREDECESSOR })).toEqual([]);
  });
});

describe('StubbedWriteAttemptJournal', () => {
  it('keeps the memory journal behavior for every operation a case does not answer', async () => {
    const journal = new StubbedWriteAttemptJournal({});
    await journal.save(recordOf(1));
    await journal.save(recordOf(2));

    expect(await journal.markReported(recordOf(1).attemptId, null)).toBe(true);
    expect(await journal.read(recordOf(1).attemptId)).toEqual(recordOf(1).asReported(null));
    expect((await journal.list(10)).records).toHaveLength(2);
    await journal.remove(recordOf(2).attemptId);
    const finalized = await journal.finalize(recordOf(1), new UnpublishedWriteOutcome('stale-predecessor'));
    expect(await journal.readOutcome(recordOf(1).attemptId)).toBe(finalized);
    expect(await journal.usage()).toMatchObject({ pending: 0, finalized: 1 });
  });

  it('answers each operation a case names from that case, and leaves the memory journal untouched', async () => {
    const refused = new Error('stubbed');
    const listing = new WriteAttemptListing({ records: [recordOf(9)], unsupportedRefs: [] });
    const journal = new StubbedWriteAttemptJournal({
      save: () => Promise.reject(refused),
      markReported: () => Promise.resolve(false),
      read: () => Promise.resolve(recordOf(9)),
      readOutcome: () => Promise.resolve(null),
      finalize: () => Promise.reject(refused),
      remove: () => Promise.reject(refused),
      list: () => Promise.resolve(listing),
    });

    expect(await refusalOf(journal.save(recordOf(1)))).toBe(refused);
    expect(await journal.markReported(recordOf(1).attemptId, null)).toBe(false);
    expect(await journal.read(recordOf(1).attemptId)).toEqual(recordOf(9));
    expect(await journal.readOutcome(recordOf(1).attemptId)).toBeNull();
    expect(await refusalOf(journal.finalize(recordOf(1), new UnpublishedWriteOutcome('stale-predecessor')))).toBe(refused);
    expect(await refusalOf(journal.remove(recordOf(1).attemptId))).toBe(refused);
    expect(await journal.list(10)).toBe(listing);
    expect(await journal.usage()).toMatchObject({ pending: 0, finalized: 0 });
  });
});
