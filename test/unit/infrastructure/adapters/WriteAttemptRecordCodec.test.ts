import { afterEach, describe, expect, it, vi } from 'vitest';
import EdgeRaceElement from '../../../../src/domain/api/EdgeRaceElement.ts';
import NodeRaceElement from '../../../../src/domain/api/NodeRaceElement.ts';
import WriteOccurrence from '../../../../src/domain/api/WriteOccurrence.ts';
import WriteRace from '../../../../src/domain/api/WriteRace.ts';
import ObservationAttemptId from '../../../../src/domain/services/custody/ObservationAttemptId.ts';
import ObservationBindings from '../../../../src/domain/services/custody/ObservationBindings.ts';
import ObservationBudget from '../../../../src/domain/services/custody/ObservationBudget.ts';
import ObservationCoordinate from '../../../../src/domain/services/custody/ObservationCoordinate.ts';
import ObservationDependencyClaim from '../../../../src/domain/services/custody/ObservationDependencyClaim.ts';
import ObservationDigest from '../../../../src/domain/services/custody/ObservationDigest.ts';
import ObservationPreparation from '../../../../src/domain/services/custody/ObservationPreparation.ts';
import ObservationQuestion from '../../../../src/domain/services/custody/ObservationQuestion.ts';
import ObservationWritePremise from '../../../../src/domain/services/custody/ObservationWritePremise.ts';
import FinalizedWriteAttempt from '../../../../src/domain/services/write/FinalizedWriteAttempt.ts';
import RetainedWriteOutcome from '../../../../src/domain/services/write/RetainedWriteOutcome.ts';
import UnpublishedWriteOutcome from '../../../../src/domain/services/write/UnpublishedWriteOutcome.ts';
import UnretainedWriteOutcome from '../../../../src/domain/services/write/UnretainedWriteOutcome.ts';
import WriteAttemptRecord from '../../../../src/domain/services/write/WriteAttemptRecord.ts';
import ObservationCustodyCborCodec from '../../../../src/infrastructure/adapters/ObservationCustodyCborCodec.ts';
import WriteAttemptRecordCodec, { OtherLayoutRecord } from '../../../../src/infrastructure/adapters/WriteAttemptRecordCodec.ts';
import codec from '../../../../src/infrastructure/codecs/CborCodec.ts';

const COMMIT = 'c'.repeat(40);
const DIGEST = new ObservationDigest('d'.repeat(64));
const ATTEMPT = new ObservationAttemptId('a'.repeat(32));
const custodyCodec = new ObservationCustodyCborCodec(codec);
const records = new WriteAttemptRecordCodec({ codec, custodyCodec });

function preparationOf(writePremise: ObservationWritePremise | null): ObservationPreparation {
  return new ObservationPreparation(ATTEMPT, new ObservationBindings({
    basis: COMMIT, observer: 'writer:alice', question: new ObservationQuestion('q', 1), purpose: 'p',
    budget: new ObservationBudget({ records: 1, bytes: 1, work: 1 }), evidence: [], dependencies: ObservationDependencyClaim.NONE,
    writePremise,
  }));
}

const PREPARATION = preparationOf(new ObservationWritePremise({ intents: DIGEST, writerId: 'alice', predecessor: null }));
const RACE = new WriteRace({ kind: 'register', subject: 'doc', key: 'title', writers: ['bob'], overflow: 0, causality: 'observed' });
const NODE_RACE = new WriteRace({ kind: 'lifecycle', subject: 'a>b:l', key: null, element: new NodeRaceElement('a>b:l'), writers: ['bob'], overflow: 0, causality: 'observed' });
const EDGE_RACE = new WriteRace({ kind: 'lifecycle', subject: 'a>b:l', key: null, element: new EdgeRaceElement({ from: 'a', to: 'b', label: 'l' }), writers: ['bob'], overflow: 0, causality: 'observed' });
const RECORD = new WriteAttemptRecord({
  preparation: PREPARATION, admission: 'plural', races: [RACE, NODE_RACE, EDGE_RACE], occurrences: [new WriteOccurrence(0, 'doc')], savedAt: 5,
});

/** A layout-3 blob as a build of this layout writes it, with `outcome` stored as given. */
function layout3(outcome: readonly (string | null)[] | null, preparation: Uint8Array = custodyCodec.encodePreparation(PREPARATION)): Uint8Array {
  return codec.encode({
    version: 3, preparation, admission: 'derived', races: [], occurrences: [], savedAt: 1, reported: false, commit: null,
    sequence: outcome === null ? null : 1, outcome,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the write attempt record codec keeps every final outcome (#1074 decision A)', () => {
  it('reads a pending record back with its races and occurrences', () => {
    expect(records.decode(records.encodePending(RECORD))).toEqual(RECORD);
  });

  it.each([
    ['retained', new RetainedWriteOutcome({ commit: COMMIT, coordinate: new ObservationCoordinate({ attemptId: ATTEMPT, binding: DIGEST, record: DIGEST }) })],
    ['unretained', new UnretainedWriteOutcome({ commit: COMMIT, retention: 'evidence-undecodable' })],
    ['unpublished', new UnpublishedWriteOutcome('stale-predecessor')],
    ['unpublished, with the successor the chain showed (review F-11)', new UnpublishedWriteOutcome('stale-predecessor', COMMIT)],
  ])('reads a finalized record with a %s outcome back as it was saved', (_kind, outcome) => {
    const finalized = new FinalizedWriteAttempt({ record: RECORD, sequence: 3, outcome });

    expect(records.decode(records.encodeFinalized(finalized))).toEqual(finalized);
  });
});

describe('the write attempt record codec refuses what the domain will not hold (#1074 decision A)', () => {
  it('reads a retained outcome whose coordinate does not parse as no record', () => {
    expect(records.decode(layout3(['retained', COMMIT, 'not-a-coordinate']))).toBeNull();
  });

  it('reads an outcome whose commit is not a full object id as no record', () => {
    expect(records.decode(layout3(['unretained', 'c'.repeat(12), 'settlement-conflict']))).toBeNull();
    expect(records.decode(layout3(['unpublished', 'stale-predecessor', 'c'.repeat(12)]))).toBeNull();
  });

  it('reads bytes that do not decode as no record', () => {
    expect(records.decode(Uint8Array.of(0xff, 0xff, 0xff))).toBeNull();
  });

  it('reads a record whose preparation does not decode, or names no write premise, as no record', () => {
    expect(records.decode(layout3(null, Uint8Array.of(1, 2, 3)))).toBeNull();
    expect(records.decode(layout3(null, custodyCodec.encodePreparation(preparationOf(null))))).toBeNull();
  });

  it.each([
    ['missing element', ['lifecycle', 'doc', null, ['bob'], 0, 'observed']],
    ['unknown element tag', ['lifecycle', 'doc', null, ['graph', 'doc'], ['bob'], 0, 'observed']],
    ['empty node element subject', ['lifecycle', 'doc', null, ['node', ''], ['bob'], 0, 'observed']],
  ])('refuses a stored lifecycle race with %s (#1096)', (_name, badRace) => {
    const bytes = codec.encode({
      version: 3, preparation: custodyCodec.encodePreparation(PREPARATION), admission: 'plural',
      races: [badRace], occurrences: [], savedAt: 1, reported: false, commit: null, sequence: null, outcome: null,
    });
    expect(records.decode(bytes)).toBeNull();
  });

  it('lets a failure that is not a domain refusal pass through', () => {
    const defect = new TypeError('a defect while rebuilding the outcome');
    vi.spyOn(ObservationCoordinate, 'parse').mockImplementation(() => { throw defect; });

    expect(() => records.decode(layout3(['retained', COMMIT, 'any']))).toThrow(defect);
  });
});

describe('the write attempt record codec names a record in another layout (#1074 decision A)', () => {
  it('names the writer while its preparation still names one', () => {
    const bytes = codec.encode({ version: 9, preparation: custodyCodec.encodePreparation(PREPARATION) });

    expect(records.decode(bytes)).toEqual(new OtherLayoutRecord(9, 'alice'));
  });

  it('names no writer when its preparation is missing, unreadable or not a write', () => {
    expect(records.decode(codec.encode({ version: 9 }))).toEqual(new OtherLayoutRecord(9, null));
    expect(records.decode(codec.encode({ version: 9, preparation: Uint8Array.of(1, 2, 3) }))).toEqual(new OtherLayoutRecord(9, null));
    expect(records.decode(codec.encode({ version: 9, preparation: custodyCodec.encodePreparation(preparationOf(null)) })))
      .toEqual(new OtherLayoutRecord(9, null));
  });
});
