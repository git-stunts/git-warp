import Coordinate from '../../../api/Coordinate.ts';
import ConeRecordError from '../../../errors/ConeRecordError.ts';
import DerivedBasisRebuildRequiredError from '../../../errors/DerivedBasisRebuildRequiredError.ts';
import HistoricalBasisUnavailableError from '../../../errors/HistoricalBasisUnavailableError.ts';
import PersistenceError from '../../../errors/PersistenceError.ts';
import { buildConeDerivationRef } from '../../../utils/ConeRefLayout.ts';
import { validateGraphName } from '../../../utils/RefLayout.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import ObservationCoordinate from '../../custody/ObservationCoordinate.ts';
import type ObservationUnavailable from '../../custody/ObservationUnavailable.ts';
import ResolvedObservation from '../../custody/ResolvedObservation.ts';
import ConeBasisHead from '../ConeBasisHead.ts';
import ConeFrontier from '../ConeFrontier.ts';
import type StoredConeBasis from '../StoredConeBasis.ts';
import DerivationSupportAssessment from './DerivationSupportAssessment.ts';
import VerifiedDerivationRecord from './VerifiedDerivationRecord.ts';
import WitnessedFrontierDerivation from './WitnessedFrontierDerivation.ts';

const REVISION_PATTERN = /^[0-9a-f]{4,64}$/u;

/** Custody resolver boundary used for O(1) Coordinate-to-basis lookup (#1484). */
export type HistoricalBasisCustody = Readonly<{
  resolve(coordinate: ObservationCoordinate): Promise<ResolvedObservation | ObservationUnavailable>;
}>;

/** Direct ref reader resolving `refs/warp/<lane>/cone/derivations/<id>` in O(1) (#1484). */
export type ReadDerivationRef = (ref: string) => Promise<string | null>;

/** Provenance predicate verifying that `revision` belongs to `lane` before direct revision reads (#1484). */
export type VerifyLaneRevision = (lane: string, revision: string) => Promise<boolean>;

/** Constructor options for `HistoricalBasisResolver` (#1484). */
export type HistoricalBasisResolverOptions = Readonly<{
  readonly lane: string;
  readonly store: Pick<ConeRecordStorePort, 'readBasisAt'>;
  readonly custody?: HistoricalBasisCustody;
  readonly readDerivationRef?: ReadDerivationRef;
  readonly verifyLaneRevision?: VerifyLaneRevision;
}>;

/**
 * Resolves pinned historical cone bases in O(1) ref and tree lookups without
 * enumerating writer refs (`for-each-ref` / `writerTips`) or replaying patch
 * history `[0..H]` (#1484). Pre-epoch bases fail closed with
 * `DerivedBasisRebuildRequiredError`; unmaterialized or unavailable historical
 * bases fail closed with `HistoricalBasisUnavailableError`.
 */
export default class HistoricalBasisResolver {
  readonly #lane: string;
  readonly #store: Pick<ConeRecordStorePort, 'readBasisAt'>;
  readonly #custody: HistoricalBasisCustody | null;
  readonly #readDerivationRef: ReadDerivationRef | null;
  readonly #verifyLaneRevision: VerifyLaneRevision | null;

  constructor(options: HistoricalBasisResolverOptions) {
    validateGraphName(options.lane);
    this.#lane = options.lane;
    this.#store = options.store;
    this.#custody = options.custody ?? null;
    this.#readDerivationRef = options.readDerivationRef ?? null;
    this.#verifyLaneRevision = options.verifyLaneRevision ?? null;
    Object.freeze(this);
  }

  /** Resolves a retained `Coordinate` via custody bindings and loads its pinned basis in O(1). */
  async fromCoordinate(coordinate: Coordinate | string): Promise<StoredConeBasis> {
    const text = coordinateText(coordinate);
    const parsed = ObservationCoordinate.parse(text);
    if (parsed === null) {
      throw new HistoricalBasisUnavailableError({ lane: this.#lane, coordinate: text, reason: 'invalid-coordinate' });
    }
    if (this.#custody === null) {
      throw new HistoricalBasisUnavailableError({ lane: this.#lane, coordinate: text, reason: 'custody-unavailable' });
    }
    const resolved = await this.#custody.resolve(parsed);
    if (!(resolved instanceof ResolvedObservation)) {
      throw new HistoricalBasisUnavailableError({ lane: this.#lane, coordinate: text, reason: resolved.reason });
    }
    return await this.#readBasisAt(resolved.preparation.bindings.basis, { coordinate: text });
  }

  /** Loads an exact pinned basis revision directly from storage after verifying lane provenance. */
  async fromRevision(revision: string): Promise<StoredConeBasis> {
    if (typeof revision !== 'string' || !REVISION_PATTERN.test(revision)) {
      throw new HistoricalBasisUnavailableError({ lane: this.#lane, revision: String(revision), reason: 'invalid-revision' });
    }
    if (this.#verifyLaneRevision === null || !(await this.#verifyLaneRevision(this.#lane, revision))) {
      throw new HistoricalBasisUnavailableError({ lane: this.#lane, revision, reason: 'unproven-lane-revision' });
    }
    return await this.#readBasisAt(revision, {});
  }

  /** Resolves `refs/warp/<lane>/cone/derivations/<derivationId>` and loads its pinned basis in O(1). */
  async fromDerivationId(derivationId: string): Promise<StoredConeBasis> {
    const ref = buildConeDerivationRef(this.#lane, derivationId);
    if (this.#readDerivationRef === null) {
      throw new HistoricalBasisUnavailableError({
        lane: this.#lane,
        derivationId,
        reason: 'derivation-ref-reader-unavailable',
      });
    }
    const revision = await this.#readDerivationRef(ref);
    if (revision === null) {
      throw new HistoricalBasisUnavailableError({ lane: this.#lane, derivationId, reason: 'derivation-ref-missing' });
    }
    return await this.#readBasisAt(revision, { derivationId });
  }

  /** Validates historical support of a `VerifiedDerivationRecord` or `WitnessedFrontierDerivation` in O(1). */
  fromVerifiedDerivation(
    subject: VerifiedDerivationRecord | WitnessedFrontierDerivation,
    expectedFrontier?: ConeFrontier | ReadonlyMap<string, string>,
  ): StoredConeBasis {
    const record = extractRecord(this.#lane, subject);
    if (!record.historicalVerification.isVerified || !record.evaluateLawCompatibility().isCompatible) {
      throw new DerivedBasisRebuildRequiredError(record.derivationRef ?? record.revision);
    }
    verifyHistoricalTarget({ lane: this.#lane, subject, record, expectedFrontier });
    return record.stored;
  }

  async #readBasisAt(
    revision: string,
    extra: Readonly<{ readonly coordinate?: string; readonly derivationId?: string }>,
  ): Promise<StoredConeBasis> {
    try {
      return await this.#store.readBasisAt(ConeBasisHead.forLane(this.#lane), revision);
    } catch (error) {
      if (error instanceof PersistenceError && isUnavailablePersistenceCode(error.code)) {
        throw new HistoricalBasisUnavailableError({ lane: this.#lane, revision, ...extra, reason: error.code });
      }
      throw error;
    }
  }
}

function coordinateText(coordinate: Coordinate | string): string {
  if (coordinate instanceof Coordinate) {
    return coordinate.toString();
  }
  if (typeof coordinate === 'string') {
    return coordinate;
  }
  throw new ConeRecordError('Historical coordinate lookup requires a Coordinate or string', {
    code: 'E_CONE_RECORD_CORRUPT',
  });
}

function extractRecord(
  lane: string,
  subject: VerifiedDerivationRecord | WitnessedFrontierDerivation,
): VerifiedDerivationRecord {
  const record = subject instanceof WitnessedFrontierDerivation ? subject.derivation : subject;
  if (!(record instanceof VerifiedDerivationRecord)) {
    throw new ConeRecordError('Historical derivation lookup requires a VerifiedDerivationRecord or WitnessedFrontierDerivation', {
      code: 'E_CONE_RECORD_CORRUPT',
    });
  }
  if (record.lane !== lane) {
    throw new ConeRecordError('Historical derivation belongs to a different lane', {
      code: 'E_CONE_RECORD_CORRUPT',
      context: { expectedLane: lane, actualLane: record.lane },
    });
  }
  return record;
}

function verifyHistoricalTarget(args: Readonly<{
  readonly lane: string;
  readonly subject: VerifiedDerivationRecord | WitnessedFrontierDerivation;
  readonly record: VerifiedDerivationRecord;
  readonly expectedFrontier: ConeFrontier | ReadonlyMap<string, string> | undefined;
}>): void {
  if (args.subject instanceof WitnessedFrontierDerivation) {
    verifyWitnessedHistoricalTarget(args.lane, args.subject, args.expectedFrontier);
    return;
  }
  if (args.expectedFrontier !== undefined && !matchesFrontier(args.record.frontier, args.expectedFrontier)) {
    throw new HistoricalBasisUnavailableError({
      lane: args.lane,
      revision: args.record.revision,
      reason: 'frontier-mismatch',
    });
  }
}

function verifyWitnessedHistoricalTarget(
  lane: string,
  subject: WitnessedFrontierDerivation,
  expectedFrontier: ConeFrontier | ReadonlyMap<string, string> | undefined,
): void {
  const assessment = DerivationSupportAssessment.for(subject, null);
  const normalized = normalizeExpectedFrontier(expectedFrontier, subject.derivation.frontier);
  if (!assessment.supportsHistoricalReadAt(normalized)) {
    throw new HistoricalBasisUnavailableError({
      lane,
      revision: subject.derivation.revision,
      reason: assessment.obstructionCode ?? 'frontier-mismatch',
    });
  }
}

function normalizeExpectedFrontier(
  expectedFrontier: ConeFrontier | ReadonlyMap<string, string> | undefined,
  fallback: ConeFrontier,
): ConeFrontier | Map<string, string> {
  if (expectedFrontier === undefined) {
    return fallback;
  }
  return expectedFrontier instanceof ConeFrontier
    ? expectedFrontier
    : new Map(expectedFrontier.entries());
}

function matchesFrontier(actual: ConeFrontier, expected: ConeFrontier | ReadonlyMap<string, string>): boolean {
  if (expected instanceof ConeFrontier) {
    return actual.equals(expected);
  }
  const entries = actual.entries();
  return entries.length === expected.size
    && entries.every(([writer, position]) => expected.get(writer) === position.sha);
}

function isUnavailablePersistenceCode(code: string): boolean {
  return code === PersistenceError.E_MISSING_OBJECT || code === PersistenceError.E_REF_NOT_FOUND;
}
