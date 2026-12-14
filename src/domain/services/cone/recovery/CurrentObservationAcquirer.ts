import ConeRecordError from '../../../errors/ConeRecordError.ts';
import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import ReferenceAdmissionPolicy from '../../ReferenceAdmissionPolicy.ts';
import ConeBasis from '../ConeBasis.ts';
import type ConeBasisScope from '../ConeBasisScope.ts';
import ConeContendedObstruction from '../ConeContendedObstruction.ts';
import ConeFrontier from '../ConeFrontier.ts';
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
  type DeltaFoldContext,
  type DeltaFoldResult,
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
import {
  extendSeededStoredDelta,
  frontierDominatesAndAdvances,
  frontierDominatesOrEquals,
  recordObservedTips,
  type SeededWitnessState,
  verifyKnownFrontierAncestry,
  verifyTipAdvanceAncestry,
} from './SeededStoredDeltaWitness.ts';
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
  workingSeed: SeededWitnessState | null;
  workingBasis: ConeBasis | null;
  workingStored: StoredConeBasis | null;
  readonly observedWriters: Set<string>;
  readonly observedTips: Map<string, Set<string>>;
  exhaustionCode: string | null;
};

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
  #cachedSeed: SeededWitnessState | null = null;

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
      workingSeed: this.#cachedSeed,
      workingBasis: null,
      workingStored: null,
      observedWriters: new Set<string>(),
      observedTips: new Map<string, Set<string>>(),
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

  #deltaContext(meteredFeed: ConePatchFeedPort): DeltaFoldContext {
    return { lane: this.#lane(), store: this.#store, meteredFeed, admission: this.#admission };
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
    const cachedBefore = this.#cachedSeed;
    const stored = await this.#readValidatedStoredBasis();
    if (stored instanceof ConeObstruction) {
      return stored;
    }
    const tipsBefore = await this.#scope.tips(meteredFeed);
    guard.chargeRefScan(tipsBefore.size);
    const deletedBefore = this.#deletedBeforeTips({ state, cachedSeed: cachedBefore, stored }, tipsBefore);
    if (deletedBefore !== null) {
      return deletedBefore;
    }
    this.#recordObservedWriters(state, tipsBefore);
    const candidate = await this.#advanceCandidate({ guard, meteredFeed, state, cachedBefore, stored, tipsBefore });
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
    sources: Readonly<{
      readonly state: AcquisitionState;
      readonly cachedSeed: SeededWitnessState | null;
      readonly stored: StoredConeBasis | null;
    }>,
    tipsBefore: ReadonlyMap<string, string>,
  ): ConeWriterDeletedObstruction | null {
    if (this.#derivation === null) {
      return null;
    }
    const deleted = deletedWorldlineWriter(sources, tipsBefore);
    return deleted === null ? null : new ConeWriterDeletedObstruction(this.#lane(), deleted);
  }

  #recordObservedWriters(state: AcquisitionState, tips: ReadonlyMap<string, string>): void {
    if (this.#derivation === null) {
      return;
    }
    for (const writerId of tips.keys()) {
      state.observedWriters.add(writerId);
    }
    recordObservedTips(state.observedTips, tips);
  }

  async #bracketAndCertify(args: Readonly<{
    readonly guard: AcquisitionAndExtensionGuard;
    readonly meteredFeed: ConePatchFeedPort;
    readonly state: AcquisitionState;
    readonly stored: StoredConeBasis | null;
    readonly tipsBefore: ReadonlyMap<string, string>;
    readonly candidate: DeltaFoldResult;
  }>): Promise<AcquiredCurrentObservation | ConeObstruction | null> {
    const tipsAfter = await this.#scope.tips(args.meteredFeed);
    args.guard.chargeRefScan(tipsAfter.size);
    const vanished = firstMissingTipWriter(args.tipsBefore, tipsAfter);
    if (vanished !== null) {
      return new ConeWriterDeletedObstruction(this.#lane(), vanished);
    }
    this.#recordObservedWriters(args.state, tipsAfter);
    const diverged = await this.#divergedBetweenTips(args.meteredFeed, args.tipsBefore, tipsAfter);
    if (diverged !== null) {
      return diverged;
    }
    return args.candidate.seed !== null
      ? await this.#certifyWitnessed({ ...args, seed: args.candidate.seed, tipsAfter })
      : await this.#certifyUnwitnessed({ ...args, tipsAfter });
  }

  async #divergedBetweenTips(
    meteredFeed: ConePatchFeedPort,
    tipsBefore: ReadonlyMap<string, string>,
    tipsAfter: ReadonlyMap<string, string>,
  ): Promise<ConeObstruction | null> {
    if (this.#derivation === null || sameTips(tipsBefore, tipsAfter)) {
      return null;
    }
    return await verifyTipAdvanceAncestry(this.#deltaContext(meteredFeed), tipsBefore, tipsAfter);
  }

  async #certifyWitnessed(args: Readonly<{
    readonly state: AcquisitionState;
    readonly stored: StoredConeBasis | null;
    readonly tipsBefore: ReadonlyMap<string, string>;
    readonly tipsAfter: ReadonlyMap<string, string>;
    readonly seed: SeededWitnessState;
  }>): Promise<AcquiredCurrentObservation | null> {
    const { witness } = args.seed;
    const assessment = DerivationSupportAssessment.for(witness, args.tipsBefore, {
      liveTipsAfter: args.tipsAfter,
    });
    if (assessment.dotMembership === 'positively-refuted') {
      throw new ConeRecordError('Current read derivation has a positively refuted dot observation', {
        code: E_DERIVATION_DOT_REFUTED,
        context: { lane: this.#lane() },
      });
    }
    if (assessment.supportsCurrentRead) {
      this.#updateCachedSeed(args.seed);
      await this.#publishBestEffort(witness.derivation.basis, args.stored);
      return Object.freeze({ basis: witness.derivation.basis, stored: witness.derivation.stored, witness });
    }
    args.state.workingSeed = args.seed;
    args.state.exhaustionCode = witnessRetryCode(assessment);
    return null;
  }

  #updateCachedSeed(candidate: SeededWitnessState): void {
    if (this.#cachedSeed === null
      || frontierDominatesOrEquals(candidate.witness.derivation.frontier, this.#cachedSeed.witness.derivation.frontier)) {
      this.#cachedSeed = candidate;
    }
  }

  async #certifyUnwitnessed(args: Readonly<{
    readonly state: AcquisitionState;
    readonly stored: StoredConeBasis | null;
    readonly tipsBefore: ReadonlyMap<string, string>;
    readonly tipsAfter: ReadonlyMap<string, string>;
    readonly candidate: DeltaFoldResult;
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
    if (expected === null || frontierDominatesAndAdvances(basis.frontier, expected.basis.frontier)) {
      await this.#store.publishBasis(this.#scope.head, basis, expected);
    }
  }

  async #advanceCandidate(args: Readonly<{
    readonly guard: AcquisitionAndExtensionGuard;
    readonly meteredFeed: ConePatchFeedPort;
    readonly state: AcquisitionState;
    readonly cachedBefore: SeededWitnessState | null;
    readonly stored: StoredConeBasis | null;
    readonly tipsBefore: ReadonlyMap<string, string>;
  }>): Promise<DeltaFoldResult | ConeObstruction> {
    if (this.#derivation !== null) {
      return await this.#advanceWorldline(this.#derivation, args);
    }
    const start = await this.#resolveScopeStart(args.state, args.stored, args.tipsBefore);
    return start instanceof ConeObstruction ? start : await foldAcquisitionDelta(this.#deltaContext(args.meteredFeed), start, args.tipsBefore);
  }

  async #advanceWorldline(
    derivation: FrontierDerivationService,
    args: Readonly<{
      readonly guard: AcquisitionAndExtensionGuard;
      readonly meteredFeed: ConePatchFeedPort;
      readonly state: AcquisitionState;
      readonly cachedBefore: SeededWitnessState | null;
      readonly stored: StoredConeBasis | null;
      readonly tipsBefore: ReadonlyMap<string, string>;
    }>,
  ): Promise<DeltaFoldResult | ConeObstruction> {
    const ctx = this.#deltaContext(args.meteredFeed);
    const seed = selectedWorkingSeed(args.state.workingSeed, args.stored);
    const diverged = await verifyKnownFrontierAncestry(ctx, {
      activeFrontier: activeWorldlineFrontier(seed, args.stored),
      knownFrontiers: candidateFrontiers({ state: args.state, cachedSeed: args.cachedBefore, stored: args.stored }),
      observedTips: args.state.observedTips,
      tipsBefore: args.tipsBefore,
    });
    if (diverged !== null) {
      return diverged;
    }
    if (seed !== null) {
      return await extendSeedCandidate(derivation, ctx, { seed, tipsBefore: args.tipsBefore, guard: args.guard });
    }
    return args.stored === null
      ? await verifyEmptyWorldline(derivation, args.tipsBefore, args.guard)
      : await foldAndWitnessStoredDelta(ctx, args.stored, args.tipsBefore);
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
}

function selectedWorkingSeed(
  workingSeed: SeededWitnessState | null,
  stored: StoredConeBasis | null,
): SeededWitnessState | null {
  return workingSeed !== null && !shouldAdoptStoredHead(stored, workingSeed) ? workingSeed : null;
}

function activeWorldlineFrontier(seed: SeededWitnessState | null, stored: StoredConeBasis | null): ConeFrontier {
  if (seed !== null) {
    return seed.witness.derivation.frontier;
  }
  return stored === null ? ConeFrontier.empty() : stored.basis.frontier;
}

function shouldAdoptStoredHead(stored: StoredConeBasis | null, workingSeed: SeededWitnessState): boolean {
  return stored !== null
    && workingSeed.witness.causalClosure.isClosed
    && workingSeed.witness.dotMembership.status === 'verified'
    && frontierDominatesAndAdvances(stored.basis.frontier, workingSeed.witness.derivation.frontier);
}

async function extendSeedCandidate(
  derivation: FrontierDerivationService,
  ctx: DeltaFoldContext,
  args: Readonly<{
    readonly seed: SeededWitnessState;
    readonly tipsBefore: ReadonlyMap<string, string>;
    readonly guard: AcquisitionAndExtensionGuard;
  }>,
): Promise<DeltaFoldResult | ConeObstruction> {
  if (frontierMatchesTips(args.seed.witness.derivation.frontier, args.tipsBefore)) {
    return witnessedCandidate(args.seed);
  }
  if (args.seed.uninspectedBaseFrontier.writerCount > 0) {
    return await extendSeededStoredDelta(ctx, args.seed, args.tipsBefore);
  }
  const extended = await derivation.extendCoverage({
    predecessor: args.seed.witness,
    frontier: args.tipsBefore,
    budget: args.guard.recoveryBudgetOptions(),
  });
  return extended instanceof ConeObstruction ? extended : witnessedCandidate(genesisSeed(extended));
}

async function verifyEmptyWorldline(
  derivation: FrontierDerivationService,
  tipsBefore: ReadonlyMap<string, string>,
  guard: AcquisitionAndExtensionGuard,
): Promise<DeltaFoldResult | ConeObstruction> {
  if (tipsBefore.size === 0) {
    return { basis: ConeBasis.empty(), stored: null, seed: null, dirty: false };
  }
  const verified = await derivation.verifyWitnessedFrontier({
    frontier: tipsBefore,
    budget: guard.recoveryBudgetOptions(),
  });
  return verified instanceof ConeObstruction ? verified : witnessedCandidate(genesisSeed(verified));
}

function genesisSeed(witness: WitnessedFrontierDerivation): SeededWitnessState {
  return Object.freeze({ witness, uninspectedBaseFrontier: ConeFrontier.empty() });
}

function witnessedCandidate(seed: SeededWitnessState): DeltaFoldResult {
  return {
    basis: seed.witness.derivation.basis,
    stored: seed.witness.derivation.stored,
    seed,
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
  sources: Readonly<{
    readonly state: AcquisitionState;
    readonly cachedSeed: SeededWitnessState | null;
    readonly stored: StoredConeBasis | null;
  }>,
  tipsBefore: ReadonlyMap<string, string>,
): string | null {
  const fromObserved = firstMissingObservedWriter(sources.state.observedWriters, tipsBefore);
  if (fromObserved !== null) {
    return fromObserved;
  }
  for (const frontier of candidateFrontiers(sources)) {
    const missing = firstMissingFrontierWriter(frontier, tipsBefore);
    if (missing !== null) {
      return missing;
    }
  }
  return null;
}

function candidateFrontiers(
  sources: Readonly<{
    readonly state: AcquisitionState;
    readonly cachedSeed: SeededWitnessState | null;
    readonly stored: StoredConeBasis | null;
  }>,
): readonly (ConeFrontier | undefined)[] {
  return [
    sources.state.workingSeed?.witness.derivation.frontier,
    sources.cachedSeed?.witness.derivation.frontier,
    sources.stored?.basis.frontier,
  ];
}
