import ConeRecordError from '../../../errors/ConeRecordError.ts';
import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import ReferenceAdmissionPolicy from '../../ReferenceAdmissionPolicy.ts';
import ConeBasis from '../ConeBasis.ts';
import type ConeBasisScope from '../ConeBasisScope.ts';
import ConeContendedObstruction from '../ConeContendedObstruction.ts';
import type ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import ConeOwnedReferenceObstruction from '../ConeOwnedReferenceObstruction.ts';
import ConeWriterDeletedObstruction from '../ConeWriterDeletedObstruction.ts';
import LaneConeScope from '../LaneConeScope.ts';
import type StoredConeBasis from '../StoredConeBasis.ts';
import AcquisitionAndExtensionGuard, {
  type AcquisitionAndExtensionGuardOptions,
} from './AcquisitionAndExtensionGuard.ts';
import { E_DERIVATION_CAUSAL_GAP } from './CausalClosureWitness.ts';
import {
  type DeltaFoldStart,
  firstMissingFrontierWriter,
  firstMissingObservedWriter,
  firstMissingTipWriter,
  foldAcquisitionDelta,
  foldAndWitnessStoredDelta,
  frontierMatchesTips,
  sameTips,
} from './CurrentObservationDeltaFold.ts';
import DerivationSupportAssessment from './DerivationSupportAssessment.ts';
import {
  E_DERIVATION_DOT_MISSING_EVIDENCE,
  E_DERIVATION_DOT_REFUTED,
} from './DotMembershipAssessment.ts';
import FrontierDerivationService from './FrontierDerivationService.ts';
import type WitnessedFrontierDerivation from './WitnessedFrontierDerivation.ts';

/** Constructor fields for `CurrentObservationAcquirer` (#1484). */
export type CurrentObservationAcquirerOptions = Readonly<{
  readonly store: ConeRecordStorePort;
  readonly feed: ConePatchFeedPort;
  readonly scope: ConeBasisScope;
  readonly admission?: ReferenceAdmissionPolicy;
}>;

/** Certified current-read basis bracketed by two matching monotone tip passes (`T_1 === T_2`, #1484). */
export type AcquiredCurrentObservation = Readonly<{
  readonly basis: ConeBasis;
  readonly stored: StoredConeBasis | null;
  readonly witness: WitnessedFrontierDerivation | null;
}>;

type AcquisitionState = {
  workingWitness: WitnessedFrontierDerivation | null;
  workingBasis: ConeBasis | null;
  workingStored: StoredConeBasis | null;
  readonly observedWriters: Set<string>;
  exhaustionCode: string | null;
};

type CandidateBasis = Readonly<{
  readonly basis: ConeBasis;
  readonly stored: StoredConeBasis | null;
  readonly witness: WitnessedFrontierDerivation | null;
  readonly dirty: boolean;
}>;

/**
 * Acquires a certified current-read basis via two-pass monotone bracketing
 * (`T_1 === T_2`), frontier-relative derivation / incremental coverage extension,
 * writer-deletion refusal (`E_WRITER_REF_DELETED`), and one cumulative
 * `AcquisitionAndExtensionGuard` across all retries (#1484).
 */
export default class CurrentObservationAcquirer {
  readonly #store: ConeRecordStorePort;
  readonly #feed: ConePatchFeedPort;
  readonly #scope: ConeBasisScope;
  readonly #admission: ReferenceAdmissionPolicy;
  readonly #derivation: FrontierDerivationService | null;
  #cachedWitness: WitnessedFrontierDerivation | null = null;

  constructor(options: CurrentObservationAcquirerOptions) {
    this.#store = options.store;
    this.#feed = options.feed;
    this.#scope = options.scope;
    this.#admission = options.admission ?? ReferenceAdmissionPolicy.CURRENT;
    this.#derivation = options.scope instanceof LaneConeScope
      ? new FrontierDerivationService({
        lane: options.scope.head.lane,
        store: options.store,
        feed: options.feed,
        admission: this.#admission,
      })
      : null;
    Object.freeze(this);
  }

  /** Acquires a certified current-read basis bracketed by matching monotone passes (`T_1 === T_2`). */
  async acquire(options?: AcquisitionAndExtensionGuardOptions): Promise<AcquiredCurrentObservation | ConeObstruction> {
    const guard = new AcquisitionAndExtensionGuard(options);
    const meteredFeed = guard.meterFeed(this.#feed);
    const state: AcquisitionState = {
      workingWitness: this.#cachedWitness,
      workingBasis: null,
      workingStored: null,
      observedWriters: new Set<string>(),
      exhaustionCode: null,
    };
    while (guard.beginAttempt()) {
      const settled = await this.#runAttempt(guard, meteredFeed, state);
      if (settled !== null) {
        return settled;
      }
    }
    return this.#exhaustedOutcome(guard.maxAttempts, state.exhaustionCode);
  }

  /** Acquires a certified current-read basis and guarantees an immutable `StoredConeBasis` for custody retention. */
  async acquireRetained(options?: AcquisitionAndExtensionGuardOptions): Promise<StoredConeBasis | ConeObstruction> {
    const acquired = await this.acquire(options);
    if (acquired instanceof ConeObstruction) {
      return acquired;
    }
    return acquired.stored ?? await this.#store.storeBasis(acquired.basis);
  }

  #lane(): string {
    return this.#scope.head.lane;
  }

  #exhaustedOutcome(attempts: number, exhaustionCode: string | null): ConeObstruction {
    if (exhaustionCode !== null) {
      throw new ConeRecordError('Current read acquisition exhausted retries on an unverified cut', {
        code: exhaustionCode,
        context: { lane: this.#lane(), attempts },
      });
    }
    return new ConeContendedObstruction(this.#lane(), attempts);
  }

  async #runAttempt(
    guard: AcquisitionAndExtensionGuard,
    meteredFeed: ConePatchFeedPort,
    state: AcquisitionState,
  ): Promise<AcquiredCurrentObservation | ConeObstruction | null> {
    const tipsBefore = await this.#scope.tips(meteredFeed);
    guard.chargeRefScan(tipsBefore.size);
    const stored = await this.#readValidatedStoredBasis();
    if (stored instanceof ConeObstruction) {
      return stored;
    }
    const deletedBefore = this.#deletedBeforeTips(state, stored, tipsBefore);
    if (deletedBefore !== null) {
      return deletedBefore;
    }
    this.#recordObservedWriters(state, tipsBefore);
    const candidate = await this.#advanceCandidate({ guard, meteredFeed, state, stored, tipsBefore });
    if (candidate instanceof ConeObstruction) {
      return candidate;
    }
    return await this.#bracketAndCertify({ guard, meteredFeed, state, stored, tipsBefore, candidate });
  }

  async #readValidatedStoredBasis(): Promise<StoredConeBasis | null | ConeObstruction> {
    const stored = await this.#store.readBasis(this.#scope.head);
    if (stored === null) {
      return null;
    }
    return this.#markObstruction(stored.basis) ?? stored;
  }

  #markObstruction(basis: ConeBasis): ConeOwnedReferenceObstruction | null {
    if (!basis.ownedReferences.holdsOwnedFacts) {
      return null;
    }
    const refusal = this.#admission.markObstruction(`cone basis ${this.#scope.head.ref()}`);
    return refusal === null ? null : new ConeOwnedReferenceObstruction(refusal);
  }

  #deletedBeforeTips(
    state: AcquisitionState,
    stored: StoredConeBasis | null,
    tipsBefore: ReadonlyMap<string, string>,
  ): ConeWriterDeletedObstruction | null {
    if (this.#derivation === null) {
      return null;
    }
    const deleted = deletedWorldlineWriter(state, stored, tipsBefore);
    return deleted === null ? null : new ConeWriterDeletedObstruction(this.#lane(), deleted);
  }

  #recordObservedWriters(state: AcquisitionState, tips: ReadonlyMap<string, string>): void {
    if (this.#derivation === null) {
      return;
    }
    for (const writerId of tips.keys()) {
      state.observedWriters.add(writerId);
    }
  }

  async #bracketAndCertify(args: Readonly<{
    readonly guard: AcquisitionAndExtensionGuard;
    readonly meteredFeed: ConePatchFeedPort;
    readonly state: AcquisitionState;
    readonly stored: StoredConeBasis | null;
    readonly tipsBefore: ReadonlyMap<string, string>;
    readonly candidate: CandidateBasis;
  }>): Promise<AcquiredCurrentObservation | ConeObstruction | null> {
    const tipsAfter = await this.#scope.tips(args.meteredFeed);
    args.guard.chargeRefScan(tipsAfter.size);
    const vanished = firstMissingTipWriter(args.tipsBefore, tipsAfter);
    if (vanished !== null) {
      return new ConeWriterDeletedObstruction(this.#lane(), vanished);
    }
    this.#recordObservedWriters(args.state, tipsAfter);
    return args.candidate.witness !== null
      ? await this.#certifyWitnessed({ ...args, witness: args.candidate.witness, tipsAfter })
      : await this.#certifyUnwitnessed({ ...args, tipsAfter });
  }

  async #certifyWitnessed(args: Readonly<{
    readonly state: AcquisitionState;
    readonly stored: StoredConeBasis | null;
    readonly tipsBefore: ReadonlyMap<string, string>;
    readonly tipsAfter: ReadonlyMap<string, string>;
    readonly witness: WitnessedFrontierDerivation;
  }>): Promise<AcquiredCurrentObservation | null> {
    const assessment = DerivationSupportAssessment.for(args.witness, args.tipsBefore, {
      liveTipsAfter: args.tipsAfter,
    });
    if (assessment.dotMembership === 'positively-refuted') {
      throw new ConeRecordError('Current read derivation has a positively refuted dot observation', {
        code: E_DERIVATION_DOT_REFUTED,
        context: { lane: this.#lane() },
      });
    }
    if (assessment.supportsCurrentRead) {
      this.#updateCachedWitness(args.witness);
      await this.#publishBestEffort(args.witness.derivation.basis, args.stored);
      return Object.freeze({
        basis: args.witness.derivation.basis,
        stored: args.witness.derivation.stored,
        witness: args.witness,
      });
    }
    args.state.workingWitness = args.witness;
    args.state.exhaustionCode = witnessRetryCode(assessment);
    return null;
  }

  #updateCachedWitness(candidate: WitnessedFrontierDerivation): void {
    if (isMonotoneWitnessAdvance(this.#cachedWitness, candidate)) {
      this.#cachedWitness = candidate;
    }
  }

  async #certifyUnwitnessed(args: Readonly<{
    readonly state: AcquisitionState;
    readonly stored: StoredConeBasis | null;
    readonly tipsBefore: ReadonlyMap<string, string>;
    readonly tipsAfter: ReadonlyMap<string, string>;
    readonly candidate: CandidateBasis;
  }>): Promise<AcquiredCurrentObservation | null> {
    if (!sameTips(args.tipsBefore, args.tipsAfter)) {
      if (this.#derivation === null) {
        args.state.workingBasis = args.candidate.basis;
        args.state.workingStored = args.candidate.stored;
      }
      args.state.exhaustionCode = null;
      return null;
    }
    const published = args.candidate.dirty
      ? await this.#store.publishBasis(this.#scope.head, args.candidate.basis, args.stored)
      : args.candidate.stored;
    return Object.freeze({ basis: args.candidate.basis, stored: published, witness: null });
  }

  async #publishBestEffort(basis: ConeBasis, expected: StoredConeBasis | null): Promise<void> {
    if (expected === null || !expected.basis.frontier.equals(basis.frontier)) {
      await this.#store.publishBasis(this.#scope.head, basis, expected);
    }
  }

  async #advanceCandidate(args: Readonly<{
    readonly guard: AcquisitionAndExtensionGuard;
    readonly meteredFeed: ConePatchFeedPort;
    readonly state: AcquisitionState;
    readonly stored: StoredConeBasis | null;
    readonly tipsBefore: ReadonlyMap<string, string>;
  }>): Promise<CandidateBasis | ConeObstruction> {
    if (this.#derivation !== null) {
      return await this.#advanceWorldline(this.#derivation, args);
    }
    const start = await this.#resolveScopeStart(args.state, args.stored, args.tipsBefore);
    return start instanceof ConeObstruction ? start : await this.#foldScopeDelta(args.meteredFeed, start, args.tipsBefore);
  }

  async #advanceWorldline(
    derivation: FrontierDerivationService,
    args: Readonly<{
      readonly guard: AcquisitionAndExtensionGuard;
      readonly meteredFeed: ConePatchFeedPort;
      readonly state: AcquisitionState;
      readonly stored: StoredConeBasis | null;
      readonly tipsBefore: ReadonlyMap<string, string>;
    }>,
  ): Promise<CandidateBasis | ConeObstruction> {
    if (args.state.workingWitness !== null) {
      return await extendWitnessCandidate(derivation, {
        predecessor: args.state.workingWitness,
        tipsBefore: args.tipsBefore,
        guard: args.guard,
      });
    }
    if (args.stored === null) {
      return await verifyEmptyWorldline(derivation, args.tipsBefore, args.guard);
    }
    return await foldAndWitnessStoredDelta(
      { lane: this.#lane(), store: this.#store, meteredFeed: args.meteredFeed, admission: this.#admission },
      args.stored,
      args.tipsBefore,
    );
  }

  async #resolveScopeStart(
    state: AcquisitionState,
    stored: StoredConeBasis | null,
    tipsBefore: ReadonlyMap<string, string>,
  ): Promise<DeltaFoldStart | ConeObstruction> {
    const existing = existingDeltaStart(state, stored);
    if (existing !== null && firstMissingFrontierWriter(existing.baseBasis.frontier, tipsBefore) === null) {
      return existing;
    }
    const seed = await this.#scope.seed();
    return seed instanceof ConeObstruction
      ? seed
      : { baseBasis: seed, baseStored: null, reseeded: existing !== null };
  }

  async #foldScopeDelta(
    meteredFeed: ConePatchFeedPort,
    start: DeltaFoldStart,
    tipsBefore: ReadonlyMap<string, string>,
  ): Promise<CandidateBasis | ConeObstruction> {
    return await foldAcquisitionDelta(
      { lane: this.#lane(), store: this.#store, meteredFeed, admission: this.#admission },
      start,
      tipsBefore,
    );
  }
}

async function extendWitnessCandidate(
  derivation: FrontierDerivationService,
  args: Readonly<{
    readonly predecessor: WitnessedFrontierDerivation;
    readonly tipsBefore: ReadonlyMap<string, string>;
    readonly guard: AcquisitionAndExtensionGuard;
  }>,
): Promise<CandidateBasis | ConeObstruction> {
  if (frontierMatchesTips(args.predecessor.derivation.frontier, args.tipsBefore)) {
    return witnessedCandidate(args.predecessor);
  }
  const extended = await derivation.extendCoverage({
    predecessor: args.predecessor,
    frontier: args.tipsBefore,
    budget: args.guard.recoveryBudgetOptions(),
  });
  return extended instanceof ConeObstruction ? extended : witnessedCandidate(extended);
}

async function verifyEmptyWorldline(
  derivation: FrontierDerivationService,
  tipsBefore: ReadonlyMap<string, string>,
  guard: AcquisitionAndExtensionGuard,
): Promise<CandidateBasis | ConeObstruction> {
  if (tipsBefore.size === 0) {
    return { basis: ConeBasis.empty(), stored: null, witness: null, dirty: false };
  }
  const verified = await derivation.verifyWitnessedFrontier({
    frontier: tipsBefore,
    budget: guard.recoveryBudgetOptions(),
  });
  return verified instanceof ConeObstruction ? verified : witnessedCandidate(verified);
}

function witnessedCandidate(witness: WitnessedFrontierDerivation): CandidateBasis {
  return {
    basis: witness.derivation.basis,
    stored: witness.derivation.stored,
    witness,
    dirty: false,
  };
}

function existingDeltaStart(state: AcquisitionState, stored: StoredConeBasis | null): DeltaFoldStart | null {
  if (state.workingBasis !== null) {
    return { baseBasis: state.workingBasis, baseStored: state.workingStored, reseeded: false };
  }
  return stored === null ? null : { baseBasis: stored.basis, baseStored: stored, reseeded: false };
}

function witnessRetryCode(assessment: DerivationSupportAssessment): string | null {
  if (assessment.causalClosure === 'torn-causal-gap') {
    return E_DERIVATION_CAUSAL_GAP;
  }
  return assessment.dotMembership === 'missing-evidence' ? E_DERIVATION_DOT_MISSING_EVIDENCE : null;
}

function deletedWorldlineWriter(
  state: AcquisitionState,
  stored: StoredConeBasis | null,
  tipsBefore: ReadonlyMap<string, string>,
): string | null {
  const fromObserved = firstMissingObservedWriter(state.observedWriters, tipsBefore);
  if (fromObserved !== null) {
    return fromObserved;
  }
  for (const frontier of candidateFrontiers(state, stored)) {
    const missing = firstMissingFrontierWriter(frontier, tipsBefore);
    if (missing !== null) {
      return missing;
    }
  }
  return null;
}

function candidateFrontiers(
  state: AcquisitionState,
  stored: StoredConeBasis | null,
): readonly (ConeFrontier | undefined)[] {
  return [state.workingWitness?.derivation.frontier, stored?.basis.frontier];
}

function isMonotoneWitnessAdvance(
  current: WitnessedFrontierDerivation | null,
  candidate: WitnessedFrontierDerivation,
): boolean {
  if (current === null) {
    return true;
  }
  const nextFrontier = candidate.derivation.frontier;
  return current.derivation.frontier.entries().every(([writer, position]) => {
    const next = nextFrontier.position(writer);
    return next !== null && next.lamport >= position.lamport;
  });
}
