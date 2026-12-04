import { describe, expect, it } from 'vitest';
import ObservationAttemptId from '../../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationBindings from '../../../../src/domain/services/custody/ObservationBindings.ts';
import ObservationBudget from '../../../../src/domain/services/custody/ObservationBudget.ts';
import ObservationDependencyClaim from '../../../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationDigest from '../../../../src/domain/services/custody/ObservationDigest.ts';
import ObservationPreparation from '../../../../src/domain/services/custody/ObservationPreparation.ts';
import ObservationQuestion from '../../../../src/domain/services/custody/ObservationQuestion.ts';
import ObservationWritePremise from '../../../../src/domain/services/custody/ObservationWritePremise.ts';
import UnpublishedWriteOutcome from '../../../../src/domain/services/write/UnpublishedWriteOutcome.ts';
import WriteAttemptRecord from '../../../../src/domain/services/write/WriteAttemptRecord.ts';
import WriteOutcomeRetention from '../../../../src/domain/services/write/WriteOutcomeRetention.ts';
import GitWriteAttemptJournalAdapter, { WRITE_OUTCOME_RETENTION } from '../../../../src/infrastructure/adapters/GitWriteAttemptJournalAdapter.ts';
import ObservationCustodyCborCodec from '../../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import codec from '../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';

/**
 * #1074 review F-2: the objects one finalization adds to the repository, by type. The #1080 cost
 * witness counts loose objects per write, so each ledger object is accounted for here.
 */
const OUTCOME = new UnpublishedWriteOutcome('stale-predecessor');

function recordOf(index: number): WriteAttemptRecord {
  return new WriteAttemptRecord({
    preparation: new ObservationPreparation(new ObservationAttemptId(index.toString(16).padStart(32, '0')), new ObservationBindings({
      basis: 'c'.repeat(40), observer: 'writer:alice', question: new ObservationQuestion('q', 1), purpose: 'p',
      budget: new ObservationBudget({ records: 1, bytes: 1, work: 1 }), evidence: [], dependencies: ObservationDependencyClaim.NONE,
      writePremise: new ObservationWritePremise({ intents: new ObservationDigest('b'.repeat(64)), writerId: 'alice', predecessor: null }),
    })),
    admission: 'derived', races: [], occurrences: [], savedAt: index,
  });
}

/** An object store that remembers every object id it ever held, so one call's new objects can be told by type. */
class CountedHistory extends InMemoryGraphAdapter {
  readonly #seen = new Map<string, 'blob' | 'tree'>();
  #added: string[] = [];

  override async writeBlob(content: Uint8Array | string): Promise<string> {
    return this.#noted(await super.writeBlob(content), 'blob');
  }

  override async writeTree(entries: string[]): Promise<string> {
    return this.#noted(await super.writeTree(entries), 'tree');
  }

  /** The types of the objects first written while `step` ran. */
  async added(step: () => Promise<unknown>): Promise<readonly string[]> {
    this.#added = [];
    await step();
    return this.#added.map((oid) => this.#seen.get(oid) ?? '').sort();
  }

  #noted(oid: string, type: 'blob' | 'tree'): string {
    if (!this.#seen.has(oid)) {
      this.#seen.set(oid, type);
      this.#added.push(oid);
    }
    return oid;
  }
}

function fixture(retention: WriteOutcomeRetention = WRITE_OUTCOME_RETENTION): { readonly history: CountedHistory; readonly journal: GitWriteAttemptJournalAdapter } {
  const history = new CountedHistory({ clock: { now: () => 1 } });
  return { history, journal: new GitWriteAttemptJournalAdapter({ graph: 'g', history, codec, custodyCodec: new ObservationCustodyCborCodec(codec), retention }) };
}

async function finalizeAdding(history: CountedHistory, journal: GitWriteAttemptJournalAdapter, record: WriteAttemptRecord): Promise<readonly string[]> {
  await journal.save(record);
  return await history.added(async () => await journal.finalize(record, OUTCOME));
}

describe('the objects one finalization writes (#1074 review F-2)', () => {
  it('writes three: the finalized record blob, its by-sequence bucket and the ledger root', async () => {
    const { history, journal } = fixture();
    await finalizeAdding(history, journal, recordOf(1));

    expect(await finalizeAdding(history, journal, recordOf(2))).toEqual(['blob', 'tree', 'tree']);
  });

  it('writes one more tree when its eviction empties part of another bucket', async () => {
    const { history, journal } = fixture(new WriteOutcomeRetention({ records: 64, recordBytes: WRITE_OUTCOME_RETENTION.recordBytes, bytes: WRITE_OUTCOME_RETENTION.bytes }));
    for (let index = 1; index <= 64; index += 1) {
      await finalizeAdding(history, journal, recordOf(index));
    }

    expect(await finalizeAdding(history, journal, recordOf(65))).toEqual(['blob', 'tree', 'tree', 'tree']);
    expect(await journal.usage()).toMatchObject({ finalized: 64, evicted: 1, lastSequence: 65 });
  });

  it('reads an outcome back without writing anything', async () => {
    const { history, journal } = fixture();
    await finalizeAdding(history, journal, recordOf(1));

    expect(await history.added(async () => await journal.readOutcome(recordOf(1).attemptId))).toEqual([]);
  });
});
