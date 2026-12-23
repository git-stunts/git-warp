import { z } from 'zod';
import EdgeRaceElement from '../../domain/api/EdgeRaceElement.ts';
import NodeRaceElement from '../../domain/api/NodeRaceElement.ts';
import type { RaceElement } from '../../domain/api/RaceElement.ts';
import WarpError from '../../domain/errors/WarpError.ts';
import WriteOccurrence from '../../domain/api/WriteOccurrence.ts';
import WriteRace from '../../domain/api/WriteRace.ts';
import ObservationCoordinate from '../../domain/services/custody/ObservationCoordinate.ts';
import ObservationDecodeFailure from '../../domain/services/custody/ObservationDecodeFailure.ts';
import FinalizedWriteAttempt, { type FinalWriteOutcome } from '../../domain/services/write/FinalizedWriteAttempt.ts';
import RetainedWriteOutcome from '../../domain/services/write/RetainedWriteOutcome.ts';
import UnpublishedWriteOutcome from '../../domain/services/write/UnpublishedWriteOutcome.ts';
import ObservationAttemptId from '../../domain/services/custody/ObservationAttemptId.ts';
import ObservationDigest from '../../domain/services/custody/ObservationDigest.ts';
import UnretainedWriteOutcome from '../../domain/services/write/UnretainedWriteOutcome.ts';
import WriteAttemptRecord from '../../domain/services/write/WriteAttemptRecord.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import type ObservationCustodyCodecPort from '../../ports/ObservationCustodyCodecPort.ts';

/**
 * 3: adds `sequence` and `outcome`, both null while an attempt is pending (#1074 decision A).
 * 2: saves `races` (#1072), and is still read, always as a pending attempt: it holds no
 * outcome, and none is made up for it. Any other layout is refused by its ref, never read:
 * version 1 came only from clones of unreleased `main` and saved no races.
 */
export const RECORD_VERSION = 3;
const PENDING_ONLY_VERSION = 2;
/** The longest commit id an outcome may name: a SHA-256 object id. */
const LONGEST_COMMIT = 'f'.repeat(64);
/** The cause of the only unpublished outcome that can follow a publication: another patch took its place. */
const STALE_PREDECESSOR = 'stale-predecessor';
const READABLE_VERSIONS: ReadonlySet<number> = new Set([PENDING_ONLY_VERSION, RECORD_VERSION]);

const otherLayoutSchema = z.object({
  version: z.number().int().nonnegative().refine((version) => !READABLE_VERSIONS.has(version)),
});
const preparedSchema = z.object({ preparation: z.instanceof(Uint8Array) });
const writersSchema = z.array(z.string());
const overflowSchema = z.number().int().nonnegative();
const causalitySchema = z.enum(['observed', 'underdetermined']);

const storedElementSchema = z.union([
  z.tuple([z.literal('node'), z.string()]),
  z.tuple([z.literal('edge'), z.string(), z.string(), z.string()]),
]);

/** A register race names its property; a lifecycle race names its graph element. */
const storedRaceSchema = z.union([
  z.tuple([z.literal('register'), z.string(), z.string(), writersSchema, overflowSchema, causalitySchema]),
  z.tuple([z.literal('lifecycle'), z.string(), z.null(), storedElementSchema, writersSchema, overflowSchema, causalitySchema]),
]);

const storedOutcomeSchema = z.union([
  z.tuple([z.literal('retained'), z.string(), z.string()]),
  z.tuple([z.literal('unretained'), z.string(), z.enum(['evidence-too-large', 'evidence-undecodable', 'settlement-conflict'])]),
  z.tuple([z.literal('unpublished'), z.string(), z.string().nullable()]),
]);

const attemptFields = {
  preparation: z.instanceof(Uint8Array),
  admission: z.enum(['derived', 'plural']),
  races: z.array(storedRaceSchema),
  occurrences: z.array(z.tuple([z.number(), z.string()])),
  savedAt: z.number(),
  reported: z.boolean(),
  commit: z.string().nullable(),
};

/** Exactly a `plural` write saved a race, as its record requires; a sequence comes only with an outcome. */
const storedRecordSchema = z.union([
  z.object({ version: z.literal(PENDING_ONLY_VERSION), ...attemptFields }),
  z.object({
    version: z.literal(RECORD_VERSION), ...attemptFields,
    sequence: z.number().int().positive().nullable(),
    outcome: storedOutcomeSchema.nullable(),
  }).refine(({ sequence, outcome }) => (sequence === null) === (outcome === null)),
]).refine(({ admission, races }) => (admission === 'plural') === (races.length > 0));

type StoredRecord = z.infer<typeof storedRecordSchema>;
type StoredOutcome = z.infer<typeof storedOutcomeSchema>;

/** A record in a layout this build does not read, known by its layout and, while it still names one, its writer. */
export class OtherLayoutRecord {
  readonly version: number;
  readonly writer: string | null;

  constructor(version: number, writer: string | null) {
    this.version = version;
    this.writer = writer;
    Object.freeze(this);
  }
}

/** What one saved blob holds: a pending attempt, a finalized one, a record in another layout, or nothing readable. */
export type DecodedWriteAttempt = WriteAttemptRecord | FinalizedWriteAttempt | OtherLayoutRecord | null;

/** Encodes and decodes write attempt records, the only place that knows their stored layout. */
export default class WriteAttemptRecordCodec {
  readonly #codec: CodecPort;
  readonly #custodyCodec: ObservationCustodyCodecPort;

  constructor(fields: { readonly codec: CodecPort; readonly custodyCodec: ObservationCustodyCodecPort }) {
    this.#codec = fields.codec;
    this.#custodyCodec = fields.custodyCodec;
    Object.freeze(this);
  }

  encodePending(record: WriteAttemptRecord): Uint8Array {
    return this.#encode(record, { sequence: null, outcome: null });
  }

  encodeFinalized(finalized: FinalizedWriteAttempt): Uint8Array {
    return this.#encode(finalized.record, { sequence: finalized.sequence, outcome: storedOutcomeOf(finalized.outcome) });
  }

  /**
   * The most bytes `record` can encode to once finalized, whatever outcome, commit and sequence it
   * ends with (#1074 review F-3): every field that finalization fills takes its longest form, and
   * nothing else in the record changes.
   */
  finalizedBound(record: WriteAttemptRecord): number {
    const longest = record.asReported(LONGEST_COMMIT);
    return Math.max(...longestOutcomes().map((outcome) => this.encodeFinalized(new FinalizedWriteAttempt({ record: longest, sequence: Number.MAX_SAFE_INTEGER, outcome })).length));
  }

  /** A blob that does not decode, or that the domain refuses to hold, is not a record, however it came to be there. */
  decode(bytes: Uint8Array): DecodedWriteAttempt {
    const stored = this.#stored(bytes);
    return stored instanceof OtherLayoutRecord || stored === null ? stored : this.#attemptOf(stored);
  }

  #encode(record: WriteAttemptRecord, finality: { readonly sequence: number | null; readonly outcome: StoredOutcome | null }): Uint8Array {
    return this.#codec.encode({
      version: RECORD_VERSION,
      preparation: this.#custodyCodec.encodePreparation(record.preparation),
      admission: record.admission,
      races: record.races.map(encodeRace),
      occurrences: record.occurrences.map(({ intentIndex, subject }) => [intentIndex, subject]),
      savedAt: record.savedAt,
      reported: record.reported,
      commit: record.commit,
      sequence: finality.sequence,
      outcome: finality.outcome === null ? null : [...finality.outcome],
    });
  }

  #stored(bytes: Uint8Array): StoredRecord | OtherLayoutRecord | null {
    try {
      const value = this.#codec.decode(bytes);
      const other = otherLayoutSchema.safeParse(value);
      if (other.success) {
        return new OtherLayoutRecord(other.data.version, this.#writerOf(value));
      }
      const parsed = storedRecordSchema.safeParse(value);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /** The writer an other-layout record still names, or null when its preparation is gone, unreadable or not a write. */
  #writerOf(value: unknown): string | null {
    const prepared = preparedSchema.safeParse(value);
    if (!prepared.success) {
      return null;
    }
    const preparation = this.#custodyCodec.decodePreparation(prepared.data.preparation);
    return preparation instanceof ObservationDecodeFailure ? null : preparation.bindings.writePremise?.writerId ?? null;
  }

  #attemptOf(stored: StoredRecord): WriteAttemptRecord | FinalizedWriteAttempt | null {
    const preparation = this.#custodyCodec.decodePreparation(stored.preparation);
    if (preparation instanceof ObservationDecodeFailure || preparation.bindings.writePremise === null) {
      return null;
    }
    const { admission, races, occurrences, savedAt, reported, commit } = stored;
    try {
      const record = new WriteAttemptRecord({
        preparation, admission, savedAt, reported, commit,
        races: races.map(decodeRace),
        occurrences: occurrences.map(([index, subject]) => new WriteOccurrence(index, subject)),
      });
      return finalizedOrPending(record, stored);
    } catch (error) {
      return refusedRecord(error);
    }
  }
}

/**
 * The longest outcome of each kind that can follow a publication: a SHA-256 commit, a full Coordinate,
 * the longest final reason, and a stale predecessor with its successor. An attempt that never
 * published keeps its cause whole (#1074 review F-34); such an outcome past the limit is refused
 * at finalization, and the attempt stays pending until custody's own cause finalizes it.
 */
function longestOutcomes(): readonly FinalWriteOutcome[] {
  const digest = new ObservationDigest('f'.repeat(64));
  const coordinate = new ObservationCoordinate({ attemptId: new ObservationAttemptId('f'.repeat(32)), binding: digest, record: digest });
  return [
    new RetainedWriteOutcome({ commit: LONGEST_COMMIT, coordinate }),
    ...(['evidence-too-large', 'evidence-undecodable', 'settlement-conflict'] as const).map((retention) => new UnretainedWriteOutcome({ commit: LONGEST_COMMIT, retention })),
    new UnpublishedWriteOutcome(STALE_PREDECESSOR, LONGEST_COMMIT),
  ];
}

/** A version-2 record, or a layout-3 one with no outcome, is pending: no outcome is made up for it. */
function finalizedOrPending(record: WriteAttemptRecord, stored: StoredRecord): WriteAttemptRecord | FinalizedWriteAttempt {
  if (stored.version !== RECORD_VERSION || stored.sequence === null || stored.outcome === null) {
    return record;
  }
  return new FinalizedWriteAttempt({ record, sequence: stored.sequence, outcome: outcomeOf(stored.outcome) });
}

function storedOutcomeOf(outcome: FinalWriteOutcome): StoredOutcome {
  if (outcome instanceof RetainedWriteOutcome) {
    return ['retained', outcome.commit, outcome.coordinate.toString()];
  }
  return outcome instanceof UnretainedWriteOutcome ? ['unretained', outcome.commit, outcome.retention] : ['unpublished', outcome.cause, outcome.successor];
}

function outcomeOf(stored: StoredOutcome): FinalWriteOutcome {
  if (stored[0] === 'unpublished') {
    return new UnpublishedWriteOutcome(stored[1], stored[2]);
  }
  if (stored[0] === 'unretained') {
    return new UnretainedWriteOutcome({ commit: stored[1], retention: stored[2] });
  }
  const coordinate = ObservationCoordinate.parse(stored[2]);
  if (coordinate === null) {
    throw new WarpError('A retained write outcome names no readable Coordinate', 'E_WRITE_OUTCOME');
  }
  return new RetainedWriteOutcome({ commit: stored[1], coordinate });
}

/** A record the domain refuses to hold, such as two races on one key, is no record; any other failure is not ours to hide. */
function refusedRecord(error: unknown): null {
  if (error instanceof WarpError) {
    return null;
  }
  throw error;
}

type StoredRace = z.infer<typeof storedRaceSchema>;

function encodeRace(race: WriteRace): StoredRace {
  if (race.kind === 'register' && race.key !== null) {
    return ['register', race.subject, race.key, [...race.writers], race.overflow, race.causality];
  }
  return ['lifecycle', race.subject, null, encodeElement(race.element), [...race.writers], race.overflow, race.causality];
}

function encodeElement(element: RaceElement | null): z.infer<typeof storedElementSchema> {
  if (element instanceof EdgeRaceElement) {
    return ['edge', element.from, element.to, element.label];
  }
  if (element instanceof NodeRaceElement) {
    return ['node', element.subject];
  }
  throw new WarpError('A lifecycle race names one element', 'E_WRITE_RACE');
}

function decodeRace(stored: StoredRace): WriteRace {
  if (stored[0] === 'register') {
    const [, subject, key, writers, overflow, causality] = stored;
    return new WriteRace({ kind: 'register', subject, key, element: null, writers, overflow, causality });
  }
  const [, subject, key, storedElement, writers, overflow, causality] = stored;
  const element = storedElement[0] === 'node'
    ? new NodeRaceElement(storedElement[1])
    : new EdgeRaceElement({ from: storedElement[1], to: storedElement[2], label: storedElement[3] });
  return new WriteRace({ kind: 'lifecycle', subject, key, element, writers, overflow, causality });
}
