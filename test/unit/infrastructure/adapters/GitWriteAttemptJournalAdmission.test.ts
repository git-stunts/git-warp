import { describe, expect, it, vi } from 'vitest';
import WriteOccurrence from '../../../../src/domain/api/WriteOccurrence.ts';
import WriteOutcomeTooLargeError from '../../../../src/domain/errors/WriteOutcomeTooLargeError.ts';
import ObservationAttemptId from '../../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationBindings from '../../../../src/domain/services/custody/ObservationBindings.ts';
import ObservationBudget from '../../../../src/domain/services/custody/ObservationBudget.ts';
import ObservationCoordinate from '../../../../src/domain/services/custody/ObservationCoordinate.ts';
import ObservationDependencyClaim from '../../../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationDigest from '../../../../src/domain/services/custody/ObservationDigest.ts';
import ObservationPreparation from '../../../../src/domain/services/custody/ObservationPreparation.ts';
import ObservationQuestion from '../../../../src/domain/services/custody/ObservationQuestion.ts';
import ObservationWritePremise from '../../../../src/domain/services/custody/ObservationWritePremise.ts';
import type { FinalWriteOutcome } from '../../../../src/domain/services/write/FinalizedWriteAttempt.ts';
import RetainedWriteOutcome from '../../../../src/domain/services/write/RetainedWriteOutcome.ts';
import UnpublishedWriteOutcome from '../../../../src/domain/services/write/UnpublishedWriteOutcome.ts';
import UnretainedWriteOutcome from '../../../../src/domain/services/write/UnretainedWriteOutcome.ts';
import WriteAttemptRecord from '../../../../src/domain/services/write/WriteAttemptRecord.ts';
import WriteOutcomeRetention from '../../../../src/domain/services/write/WriteOutcomeRetention.ts';
import { buildWriteAttemptRef } from '../../../../src/domain/utils/WriteAttemptRefLayout.ts';
import GitWriteAttemptJournalAdapter, { WRITE_OUTCOME_RETENTION } from '../../../../src/infrastructure/adapters/GitWriteAttemptJournalAdapter.ts';
import ObservationCustodyCborCodec from '../../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import WriteAttemptRecordCodec from '../../../../src/infrastructure/adapters/WriteAttemptRecordCodec.ts';
import codec, { MAX_CBOR_DECODE_BYTES } from '../../../../src/infrastructure/codecs/CborCodec.ts';
import InMemoryGraphAdapter from '../../../helpers/InMemoryGraphAdapter.ts';

/**
 * #1074 review F-3: a write is admitted only once the largest size its finalized record could
 * have fits the per-record limit, so a write that publishes can always keep its final outcome.
 */
const custodyCodec = new ObservationCustodyCborCodec(codec);
const records = new WriteAttemptRecordCodec({ codec, custodyCodec });
const MIB = 1024 * 1024;

/** A record of `index` whose occurrences hold `subjectBytes` bytes of subjects in all. */
function recordOf(index: number, subjectBytes = 0): WriteAttemptRecord {
  const subjects = subjectBytes === 0 ? [] : Array.from({ length: 16 }, (_, at) => new WriteOccurrence(at, 's'.repeat(Math.ceil(subjectBytes / 16))));
  return new WriteAttemptRecord({
    preparation: new ObservationPreparation(new ObservationAttemptId(index.toString(16).padStart(32, '0')), new ObservationBindings({
      basis: 'c'.repeat(40), observer: 'writer:alice', question: new ObservationQuestion('q', 1), purpose: 'p',
      budget: new ObservationBudget({ records: 1, bytes: 1, work: 1 }), evidence: [], dependencies: ObservationDependencyClaim.NONE,
      writePremise: new ObservationWritePremise({ intents: new ObservationDigest('b'.repeat(64)), writerId: 'alice', predecessor: null }),
    })),
    admission: 'derived', races: [], occurrences: subjects, savedAt: index,
  });
}

function fixture(retention: WriteOutcomeRetention = WRITE_OUTCOME_RETENTION): { readonly history: InMemoryGraphAdapter; readonly journal: GitWriteAttemptJournalAdapter } {
  const history = new InMemoryGraphAdapter({ clock: { now: () => 1 } });
  return { history, journal: new GitWriteAttemptJournalAdapter({ graph: 'g', history, codec, custodyCodec, retention }) };
}

/** A retention whose per-record limit is `recordBytes`, with room for `held` such records. */
function retentionOf(recordBytes: number, held = 4): WriteOutcomeRetention {
  return new WriteOutcomeRetention({ records: 64, recordBytes, bytes: held * recordBytes });
}

function refusalOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(() => null, (error: unknown) => error);
}

const COORDINATE = ObservationCoordinate.parse(`warp-observation:1:${'f'.repeat(32)}:${'a'.repeat(64)}:${'b'.repeat(64)}`);

/** The longest outcome of each kind a write that publishes can end with. */
function outcomes(): readonly FinalWriteOutcome[] {
  if (COORDINATE === null) {
    throw new Error('expected a Coordinate');
  }
  return [
    new RetainedWriteOutcome({ commit: 'e'.repeat(64), coordinate: COORDINATE }),
    new UnretainedWriteOutcome({ commit: 'e'.repeat(64), retention: 'evidence-undecodable' }),
    new UnpublishedWriteOutcome('stale-predecessor', 'e'.repeat(64)),
  ];
}

describe('the default write outcome retention (#1074 review F-3)', () => {
  it('keeps 4,096 records and 256 MiB, each at most the 5 MiB the journal codec decodes', () => {
    expect([WRITE_OUTCOME_RETENTION.records, WRITE_OUTCOME_RETENTION.bytes, WRITE_OUTCOME_RETENTION.recordBytes]).toEqual([4096, 256 * MIB, 5 * MIB]);
    expect(WRITE_OUTCOME_RETENTION.recordBytes).toBe(MAX_CBOR_DECODE_BYTES);
  });
});

describe('the journal admits a write only when its finalized record fits (#1074 review F-3)', () => {
  it('admits a record whose largest finalized size is exactly the limit, and refuses one byte less', async () => {
    const record = recordOf(1, 1000);
    const bound = records.finalizedBound(record);
    const exact = fixture(retentionOf(bound));
    await exact.journal.save(record);
    expect(await exact.journal.read(record.attemptId)).toEqual(record);

    const under = fixture(retentionOf(bound - 1));
    const writeBlob = vi.spyOn(under.history, 'writeBlob');
    const refused = await refusalOf(under.journal.save(record));

    expect(refused).toBeInstanceOf(WriteOutcomeTooLargeError);
    expect(refused).toMatchObject({ attempt: record.attemptId.value, bytes: bound, limit: bound - 1 });
    expect(writeBlob).not.toHaveBeenCalled();
    expect(await under.history.readRef(buildWriteAttemptRef('g', record.attemptId.value))).toBeNull();
  });

  it('bounds every outcome a published write can end with: none encodes past the bound, so finalization at the limit is never refused', async () => {
    for (const [index, outcome] of outcomes().entries()) {
      const record = recordOf(index + 1, 1000);
      const { journal } = fixture(retentionOf(records.finalizedBound(record)));
      await journal.save(record);

      const finalized = await journal.finalize(record.asReported('e'.repeat(64)), outcome);

      expect(finalized.outcome).toBe(outcome);
      expect((await journal.usage()).finalizedBytes).toBeLessThanOrEqual(records.finalizedBound(record));
      expect(await journal.read(record.attemptId)).toBeNull();
    }
  });

  it('keeps a long cause of an attempt that never published whole, and reads it back (#1074 review F-34)', async () => {
    const { journal } = fixture();
    const record = recordOf(1, 1000);
    const cause = `access-denied: ${'x'.repeat(64 * 1024)}`;
    await journal.save(record);

    await journal.finalize(record, new UnpublishedWriteOutcome(cause));

    const kept = await journal.readOutcome(record.attemptId);
    expect(kept?.outcome).toEqual(new UnpublishedWriteOutcome(cause));
  });

  it('refuses, at finalization and with nothing kept, a cause of an attempt that never published past the record limit, so it stays pending (#1074 review F-34)', async () => {
    const record = recordOf(1, 1000);
    const { journal } = fixture(retentionOf(records.finalizedBound(record)));
    await journal.save(record);

    const refused = await refusalOf(journal.finalize(record, new UnpublishedWriteOutcome(`access-denied: ${'x'.repeat(4096)}`)));

    expect(refused).toBeInstanceOf(WriteOutcomeTooLargeError);
    expect(await journal.readOutcome(record.attemptId)).toBeNull();
    expect(await journal.read(record.attemptId)).toEqual(record);
  });

  it('refuses a record over the default 5 MiB limit before it saves anything', async () => {
    const { history, journal } = fixture();
    const record = recordOf(1, 5 * MIB);

    const refused = await refusalOf(journal.save(record));

    expect(refused).toBeInstanceOf(WriteOutcomeTooLargeError);
    expect(refused).toMatchObject({ code: 'E_WRITE_OUTCOME_TOO_LARGE', limit: 5 * MIB });
    expect((await history.readRefTargets('refs/warp-local/')).size).toBe(0);
  });

  it('admits a write far over the 64 KiB limit an earlier draft set', async () => {
    const { journal } = fixture();
    const record = recordOf(1, 200 * 1024);
    await journal.save(record);

    const finalized = await journal.finalize(record, new UnpublishedWriteOutcome('stale-predecessor'));

    expect(finalized.sequence).toBe(1);
    expect((await journal.usage()).finalizedBytes).toBeGreaterThan(200 * 1024);
  });
});

describe('retention capacity under concurrent finalizations near the limit (#1074 review F-3)', () => {
  it('finalizes every admitted attempt, evicting older outcomes so the byte budget always holds', async () => {
    const attempts = [1, 2, 3, 4, 5].map((index) => recordOf(index, 2000));
    const limit = Math.max(...attempts.map((record) => records.finalizedBound(record)));
    const { journal } = fixture(new WriteOutcomeRetention({ records: 64, recordBytes: limit, bytes: Math.floor(2.5 * limit) }));
    for (const record of attempts) {
      await journal.save(record);
    }

    const finalized = await Promise.all(attempts.map(async (record) => await journal.finalize(record, new UnpublishedWriteOutcome('stale-predecessor'))));

    expect(finalized.map(({ sequence }) => sequence).sort()).toEqual([1, 2, 3, 4, 5]);
    const usage = await journal.usage();
    expect(usage).toMatchObject({ pending: 0, lastSequence: 5 });
    expect(usage.evicted).toBeGreaterThan(0);
    expect(usage.finalized + usage.evicted).toBe(5);
    expect(usage.finalizedBytes).toBeLessThanOrEqual(Math.floor(2.5 * limit));
    expect(await journal.attemptsOf('alice')).toContain(finalized.find(({ sequence }) => sequence === 5)?.record.attemptId.value);
  });
});
