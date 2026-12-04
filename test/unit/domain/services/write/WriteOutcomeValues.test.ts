import { describe, expect, it } from 'vitest';
import WarpError from '../../../../../src/domain/errors/WarpError.ts';
import ObservationAttemptId from '../../../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationBindings from '../../../../../src/domain/services/custody/ObservationBindings.ts';
import ObservationBudget from '../../../../../src/domain/services/custody/ObservationBudget.ts';
import ObservationCoordinate from '../../../../../src/domain/services/custody/ObservationCoordinate.ts';
import ObservationDependencyClaim from '../../../../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationDigest from '../../../../../src/domain/services/custody/ObservationDigest.ts';
import ObservationPreparation from '../../../../../src/domain/services/custody/ObservationPreparation.ts';
import ObservationQuestion from '../../../../../src/domain/services/custody/ObservationQuestion.ts';
import ObservationWritePremise from '../../../../../src/domain/services/custody/ObservationWritePremise.ts';
import FinalizedWriteAttempt from '../../../../../src/domain/services/write/FinalizedWriteAttempt.ts';
import RetainedWriteOutcome from '../../../../../src/domain/services/write/RetainedWriteOutcome.ts';
import UnpublishedWriteCause from '../../../../../src/domain/services/write/UnpublishedWriteCause.ts';
import UnpublishedWriteOutcome from '../../../../../src/domain/services/write/UnpublishedWriteOutcome.ts';
import UnretainedWriteOutcome from '../../../../../src/domain/services/write/UnretainedWriteOutcome.ts';
import WriteAttemptRecord from '../../../../../src/domain/services/write/WriteAttemptRecord.ts';
import WriteJournalUsage from '../../../../../src/domain/services/write/WriteJournalUsage.ts';
import WriteOutcomeRetention from '../../../../../src/domain/services/write/WriteOutcomeRetention.ts';

const COMMIT = 'c'.repeat(40);
const DIGEST = new ObservationDigest('d'.repeat(64));
const ATTEMPT = new ObservationAttemptId('a'.repeat(32));
const COORDINATE = new ObservationCoordinate({ attemptId: ATTEMPT, binding: DIGEST, record: DIGEST });
const RECORD = new WriteAttemptRecord({
  preparation: new ObservationPreparation(ATTEMPT, new ObservationBindings({
    basis: COMMIT, observer: 'writer:alice', question: new ObservationQuestion('q', 1), purpose: 'p',
    budget: new ObservationBudget({ records: 1, bytes: 1, work: 1 }), evidence: [], dependencies: ObservationDependencyClaim.NONE,
    writePremise: new ObservationWritePremise({ intents: DIGEST, writerId: 'alice', predecessor: null }),
  })),
  admission: 'derived', races: [], occurrences: [], savedAt: 1,
});

/** The error a constructor threw, so a test can assert its type and code together. */
function refusal(construct: () => object): WarpError | null {
  try {
    construct();
    return null;
  } catch (error) {
    return error instanceof WarpError ? error : null;
  }
}

describe('a finalized write attempt (#1074 decision A)', () => {
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('refuses finalization sequence %s', (sequence) => {
    expect(refusal(() => new FinalizedWriteAttempt({ record: RECORD, sequence, outcome: new UnpublishedWriteOutcome('stale-predecessor') })))
      .toMatchObject({ code: 'E_WRITE_OUTCOME', message: 'A finalization sequence is a positive safe integer' });
  });

  it('refuses an outcome that is not one of the three final outcome types, even one of the same shape', () => {
    expect(refusal(() => new FinalizedWriteAttempt({ record: RECORD, sequence: 1, outcome: { cause: 'stale-predecessor', successor: null } })))
      .toMatchObject({ code: 'E_WRITE_OUTCOME', message: 'A finalized write attempt holds a final outcome' });
  });

  it.each([
    ['retained', new RetainedWriteOutcome({ commit: COMMIT, coordinate: COORDINATE })],
    ['unretained', new UnretainedWriteOutcome({ commit: COMMIT, retention: 'evidence-too-large' })],
    ['unpublished', new UnpublishedWriteOutcome('stale-predecessor')],
  ])('holds a %s outcome, frozen, and names the record writer', (_kind, outcome) => {
    const finalized = new FinalizedWriteAttempt({ record: RECORD, sequence: 7, outcome });

    expect(finalized.outcome).toBe(outcome);
    expect(finalized.sequence).toBe(7);
    expect(finalized.writer).toBe('alice');
    expect(Object.isFrozen(finalized)).toBe(true);
  });
});

describe('final write outcomes (#1074 decision A)', () => {
  it('refuses an unpublished outcome with no cause', () => {
    expect(refusal(() => new UnpublishedWriteOutcome(''))).toMatchObject({ code: 'E_WRITE_OUTCOME' });
  });

  it('names a successor only by its full commit id (review F-11)', () => {
    expect(new UnpublishedWriteOutcome('stale-predecessor', COMMIT).successor).toBe(COMMIT);
    expect(new UnpublishedWriteOutcome('stale-predecessor').successor).toBeNull();
    expect(refusal(() => new UnpublishedWriteOutcome('stale-predecessor', 'c'.repeat(12)))).toMatchObject({ code: 'E_WRITE_OUTCOME' });
  });

  it('holds a cause whole, however long, and refuses an empty one (#1074 review F-34)', () => {
    expect(new UnpublishedWriteOutcome('x'.repeat(64 * 1024)).cause).toHaveLength(64 * 1024);
    expect(new UnpublishedWriteOutcome('\u00e9'.repeat(4096)).cause).toBe('\u00e9'.repeat(4096));
    expect(refusal(() => new UnpublishedWriteOutcome(''))).toMatchObject({ code: 'E_WRITE_OUTCOME' });
  });

  it('refuses an empty unpublished cause to check, and freezes a cause it holds (#1074 review F-26)', () => {
    expect(refusal(() => new UnpublishedWriteCause(''))).toMatchObject({ code: 'E_WRITE_OUTCOME', message: 'An unpublished write cause is not empty' });
    expect(new UnpublishedWriteCause('attempt-cancelled').text).toBe('attempt-cancelled');
    expect(Object.isFrozen(new UnpublishedWriteCause('attempt-cancelled'))).toBe(true);
  });

  it.each(['settlement-refused', 'settlement-unacknowledged', 'settlement-unverified'] as const)(
    'refuses unretained reason %s, which a repeated settle can still change',
    (retention) => {
      // @ts-expect-error A JavaScript caller can pass a reason that is not final.
      expect(refusal(() => new UnretainedWriteOutcome({ commit: COMMIT, retention })))
        .toMatchObject({ code: 'E_WRITE_OUTCOME', message: 'Only a final unretained answer is a write outcome; any other stays pending' });
    },
  );

  it.each([
    ['an abbreviated id', COMMIT.slice(0, 12)],
    ['an upper-case id', 'C'.repeat(40)],
    ['a 41-digit id', 'c'.repeat(41)],
    ['an empty id', ''],
  ])('refuses a commit given as %s', (_case, commit) => {
    expect(refusal(() => new RetainedWriteOutcome({ commit, coordinate: COORDINATE })))
      .toMatchObject({ code: 'E_WRITE_OUTCOME', message: 'A retained write outcome names a full commit id' });
    expect(refusal(() => new UnretainedWriteOutcome({ commit, retention: 'settlement-conflict' })))
      .toMatchObject({ code: 'E_WRITE_OUTCOME', message: 'An unretained write outcome names a full commit id' });
  });

  it('accepts a full SHA-256 commit id', () => {
    expect(new RetainedWriteOutcome({ commit: 'e'.repeat(64), coordinate: COORDINATE }).commit).toBe('e'.repeat(64));
  });
});

describe('write journal usage and retention bounds (#1074 decision A)', () => {
  const USAGE = { pending: 0, finalized: 0, finalizedBytes: 0, evicted: 0, lastSequence: 0 };

  it.each(['pending', 'finalized', 'finalizedBytes', 'evicted', 'lastSequence'] as const)('refuses a negative or fractional %s count', (field) => {
    for (const value of [-1, 0.5, Number.NaN]) {
      expect(refusal(() => new WriteJournalUsage({ ...USAGE, [field]: value }))).toMatchObject({ code: 'E_WRITE_JOURNAL_USAGE' });
    }
  });

  it.each([
    ['records', { records: 0, recordBytes: 1, bytes: 1 }],
    ['records', { records: 2.5, recordBytes: 1, bytes: 1 }],
    ['recordBytes', { records: 1, recordBytes: 0, bytes: 1 }],
    ['recordBytes', { records: 1, recordBytes: Number.POSITIVE_INFINITY, bytes: 1 }],
    ['bytes', { records: 1, recordBytes: 1, bytes: 0 }],
    ['bytes, below one record at the per-record limit,', { records: 4, recordBytes: 10, bytes: 9 }],
  ])('refuses a retention whose %s bound is not a positive safe integer', (_field, bounds) => {
    expect(refusal(() => new WriteOutcomeRetention(bounds))).toMatchObject({ code: 'E_WRITE_OUTCOME_RETENTION' });
  });

  it('is exceeded by more records or more bytes than it keeps, and admits a record up to its per-record limit', () => {
    const retention = new WriteOutcomeRetention({ records: 2, recordBytes: 10, bytes: 20 });

    expect(retention.bytes).toBe(20);
    expect(retention.exceededBy({ records: 2, bytes: 20 })).toBe(false);
    expect(retention.exceededBy({ records: 3, bytes: 0 })).toBe(true);
    expect(retention.exceededBy({ records: 1, bytes: 21 })).toBe(true);
    expect(retention.admits(10)).toBe(true);
    expect(retention.admits(11)).toBe(false);
  });
});
