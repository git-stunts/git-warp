import ConeRecordError from '../../../errors/ConeRecordError.ts';
import SelectionDirectoryLayout from '../../../retained/SelectionDirectoryLayout.ts';
import type ConePatchFeedPort from '../../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../../ports/ConeRecordStorePort.ts';
import type ReferenceAdmissionPolicy from '../../ReferenceAdmissionPolicy.ts';
import ReferenceAdmissionStep from '../../ReferenceAdmissionStep.ts';
import type CapturedConeBasis from '../CapturedConeBasis.ts';
import ConeBasis from '../ConeBasis.ts';
import ConeBasisHead from '../ConeBasisHead.ts';
import ConeCapturedBasisObstruction from '../ConeCapturedBasisObstruction.ts';
import ConeFrontier from '../ConeFrontier.ts';
import ConeObstruction from '../ConeObstruction.ts';
import ConeOwnedReferenceObstruction from '../ConeOwnedReferenceObstruction.ts';
import ConeWriterDeletedObstruction from '../ConeWriterDeletedObstruction.ts';
import type StoredConeBasis from '../StoredConeBasis.ts';
import AcquisitionAndExtensionGuard, { type AcquisitionAndExtensionGuardOptions } from './AcquisitionAndExtensionGuard.ts';
import { E_DERIVATION_CAUSAL_GAP } from './CausalClosureWitness.ts';
import {
  type DeltaFoldContext,
  firstMissingFrontierWriter,
  firstMissingTipWriter,
  foldAndWitnessStoredDelta,
} from './CurrentObservationDeltaFold.ts';
import DerivationSupportAssessment from './DerivationSupportAssessment.ts';
import { E_DERIVATION_DOT_MISSING_EVIDENCE, E_DERIVATION_DOT_REFUTED } from './DotMembershipAssessment.ts';
import FrontierDerivationService from './FrontierDerivationService.ts';
import {
  frontierDominatesAndAdvances,
  verifyKnownFrontierAncestry,
  verifyTipAdvanceAncestry,
} from './SeededStoredDeltaWitness.ts';
import type WitnessedFrontierDerivation from './WitnessedFrontierDerivation.ts';

const E_CONE_REBUILD_FRONTIER = 'E_CONE_REBUILD_FRONTIER';

/** Constructor fields for `CapturedWorldlineAcquirer` (#1484). */
export type CapturedWorldlineAcquirerOptions = Readonly<{
  readonly lane: string;
  readonly store: ConeRecordStorePort;
  readonly feed: ConePatchFeedPort;
  readonly admission?: ReferenceAdmissionPolicy;
  readonly directory?: SelectionDirectoryLayout;
}>;

type DerivedCapturedBasis = Readonly<{
  readonly basis: ConeBasis;
  readonly stored: StoredConeBasis | null;
  readonly witness: WitnessedFrontierDerivation | null;
}>;

type CapturedTopology = Readonly<{
  readonly currentHead: StoredConeBasis | null;
  readonly seed: StoredConeBasis | null;
  readonly tips: ReadonlyMap<string, string>;
  readonly liveTips: ReadonlyMap<string, string>;
}>;

type CapturedDeriveArgs = Readonly<{
  readonly guard: AcquisitionAndExtensionGuard;
  readonly ctx: DeltaFoldContext;
  readonly currentHead: StoredConeBasis | null;
  readonly seed: StoredConeBasis | null;
  readonly tips: ReadonlyMap<string, string>;
}>;

/**
 * Acquires, witnesses, and safely promotes a worldline traversal's captured
 * frontier under `AcquisitionAndExtensionGuard`, validating live `cone/head`
 * up front and verifying writer deletion, first-parent ancestry, causal
 * closure, and exact dot membership before any `cone/head` publication (#1484).
 */
export default class CapturedWorldlineAcquirer {
  readonly #lane: string;
  readonly #head: ConeBasisHead;
  readonly #store: ConeRecordStorePort;
  readonly #feed: ConePatchFeedPort;
  readonly #admission: ReferenceAdmissionPolicy;
  readonly #directory: SelectionDirectoryLayout;
  readonly #derivation: FrontierDerivationService;

  constructor(options: CapturedWorldlineAcquirerOptions) {
    this.#lane = options.lane;
    this.#head = ConeBasisHead.forLane(options.lane);
    this.#store = options.store;
    this.#feed = options.feed;
    this.#admission = ReferenceAdmissionStep.under(options.admission).policy;
    this.#directory = options.directory ?? SelectionDirectoryLayout.CURRENT;
    this.#derivation = new FrontierDerivationService({
      lane: options.lane, store: options.store, feed: options.feed, admission: this.#admission, directory: this.#directory,
    });
    Object.freeze(this);
  }

  /** Acquires and certifies the captured worldline basis under `options` guard bounds. */
  async acquire(capture: CapturedConeBasis, options?: AcquisitionAndExtensionGuardOptions): Promise<ConeBasis | ConeObstruction> {
    const acquired = await this.#acquireInternal(capture, options);
    return acquired instanceof ConeObstruction ? acquired : acquired.basis;
  }

  /** Acquires, certifies, and ensures immutable storage of the captured worldline basis. */
  async acquireStored(capture: CapturedConeBasis, options?: AcquisitionAndExtensionGuardOptions): Promise<StoredConeBasis | ConeObstruction> {
    const acquired = await this.#acquireInternal(capture, options);
    return acquired instanceof ConeObstruction ? acquired : (acquired.stored ?? await this.#store.storeBasis(acquired.basis));
  }

  async #acquireInternal(capture: CapturedConeBasis, options?: AcquisitionAndExtensionGuardOptions): Promise<DerivedCapturedBasis | ConeObstruction> {
    const guard = new AcquisitionAndExtensionGuard(options);
    const meteredFeed = guard.meterFeed(this.#feed);
    const ctx: DeltaFoldContext = {
      lane: this.#lane,
      store: this.#store,
      meteredFeed,
      admission: this.#admission,
      directory: this.#directory,
      chargeBaseHistoryWalk: (count) => { guard.chargeBaseHistoryWalk(count); },
    };
    const currentHead = await this.#readValidatedHead();
    if (currentHead instanceof ConeObstruction) { return currentHead; }
    const tips = capture.writerTips();
    const liveTips = await meteredFeed.writerTips(this.#lane, { maxEntries: guard.remainingRefScanAllowance() + 1 });
    guard.chargeRefScan(liveTips.size);
    const seed = await this.#readValidatedSeed(capture.seedRevision, currentHead);
    if (seed instanceof ConeObstruction) { return seed; }
    const obstructed = await this.#checkTopology(ctx, { currentHead, seed, tips, liveTips });
    if (obstructed !== null) { return obstructed; }
    return await this.#deriveAndPromote({ guard, ctx, currentHead, seed, tips });
  }

  async #readValidatedHead(): Promise<StoredConeBasis | null | ConeObstruction> {
    const currentHead = await this.#store.readBasis(this.#head);
    return currentHead === null ? null : this.#checkMark(currentHead);
  }

  async #readValidatedSeed(
    seedRevision: string | null,
    currentHead: StoredConeBasis | null,
  ): Promise<StoredConeBasis | null | ConeObstruction> {
    if (seedRevision === null) { return null; }
    if (currentHead !== null && currentHead.revision === seedRevision) { return currentHead; }
    return this.#checkMark(await this.#store.readBasisAt(this.#head, seedRevision));
  }

  #checkMark(stored: StoredConeBasis): StoredConeBasis | ConeOwnedReferenceObstruction {
    if (!stored.basis.ownedReferences.holdsOwnedFacts) { return stored; }
    const refusal = ReferenceAdmissionStep.under(this.#admission).refusedMark(`cone basis ${this.#head.ref()}`);
    return refusal === null ? stored : new ConeOwnedReferenceObstruction(refusal);
  }

  async #checkTopology(ctx: DeltaFoldContext, state: CapturedTopology): Promise<ConeObstruction | null> {
    const missing = missingCapturedWriter(state);
    if (missing !== null) { return new ConeWriterDeletedObstruction(this.#lane, missing); }
    const fromSeed = await verifyFrontierAncestry(ctx, state.seed, state.tips);
    if (fromSeed !== null) { return fromSeed; }
    const fromTips = await verifyTipAdvanceAncestry(ctx, state.tips, state.liveTips);
    return fromTips ?? await verifyFrontierAncestry(ctx, state.currentHead, state.liveTips);
  }

  async #deriveAndPromote(args: CapturedDeriveArgs): Promise<DerivedCapturedBasis | ConeObstruction> {
    const derived = await this.#deriveCaptured(args);
    if (derived instanceof ConeObstruction) { return derived; }
    if (derived.witness !== null) { assertCapturedWitnessSupported(this.#lane, derived.witness, args.tips); }
    await this.#publishBestEffort(args.ctx, derived.basis, args.currentHead);
    return derived;
  }

  async #deriveCaptured(args: CapturedDeriveArgs): Promise<DerivedCapturedBasis | ConeObstruction> {
    try {
      return args.seed !== null
        ? await this.#deriveFromSeed(args.ctx, args.seed, args.tips)
        : await this.#deriveFromEmpty(args.guard, args.tips);
    } catch (error) {
      if (error instanceof ConeRecordError && error.code === E_CONE_REBUILD_FRONTIER) { return new ConeCapturedBasisObstruction(); }
      throw error;
    }
  }

  async #deriveFromSeed(ctx: DeltaFoldContext, seed: StoredConeBasis, tips: ReadonlyMap<string, string>): Promise<DerivedCapturedBasis | ConeObstruction> {
    const folded = await foldAndWitnessStoredDelta(ctx, seed, tips);
    if (folded instanceof ConeObstruction) { return folded; }
    return { basis: folded.basis, stored: folded.stored, witness: folded.seed.witness };
  }

  async #deriveFromEmpty(guard: AcquisitionAndExtensionGuard, tips: ReadonlyMap<string, string>): Promise<DerivedCapturedBasis | ConeObstruction> {
    if (tips.size === 0) { return { basis: ConeBasis.empty(), stored: null, witness: null }; }
    const verified = await this.#derivation.verifyWitnessedFrontier({ frontier: tips, budget: guard.recoveryBudgetOptions() });
    return verified instanceof ConeObstruction
      ? verified
      : { basis: verified.derivation.basis, stored: verified.derivation.stored, witness: verified };
  }

  async #publishBestEffort(
    ctx: DeltaFoldContext,
    basis: ConeBasis,
    currentHead: StoredConeBasis | null,
  ): Promise<void> {
    if (basis.frontier.writerCount === 0) { return; }
    if (currentHead === null) {
      await this.#store.publishBasis(this.#head, basis, null);
      return;
    }
    if (!frontierDominatesAndAdvances(basis.frontier, currentHead.basis.frontier)) { return; }
    const diverged = await verifyFrontierAncestry(ctx, currentHead, frontierTipMap(basis.frontier));
    if (diverged === null) {
      await this.#store.publishBasis(this.#head, basis, currentHead);
    }
  }
}

async function verifyFrontierAncestry(
  ctx: DeltaFoldContext,
  stored: StoredConeBasis | null,
  tipsBefore: ReadonlyMap<string, string>,
): Promise<ConeObstruction | null> {
  if (stored === null) { return null; }
  return await verifyKnownFrontierAncestry(ctx, {
    activeFrontier: ConeFrontier.empty(),
    knownFrontiers: [stored.basis.frontier],
    tipsBefore,
  });
}

function frontierOf(stored: StoredConeBasis | null): ConeFrontier | undefined {
  return stored === null ? undefined : stored.basis.frontier;
}

function frontierTipMap(frontier: ConeFrontier): ReadonlyMap<string, string> {
  return new Map(frontier.entries().map(([writerId, pos]) => [writerId, pos.sha]));
}

function missingCapturedWriter(state: CapturedTopology): string | null {
  return firstMissingFrontierWriter(frontierOf(state.seed), state.tips)
    ?? firstMissingTipWriter(state.tips, state.liveTips)
    ?? firstMissingFrontierWriter(frontierOf(state.currentHead), state.liveTips);
}

function assertCapturedWitnessSupported(lane: string, witness: WitnessedFrontierDerivation, tips: ReadonlyMap<string, string>): void {
  const assessment = DerivationSupportAssessment.for(witness, tips);
  if (assessment.dotMembership === 'positively-refuted') {
    throw new ConeRecordError('Captured worldline derivation has a positively refuted dot observation', { code: E_DERIVATION_DOT_REFUTED, context: { lane } });
  }
  if (assessment.causalClosure === 'torn-causal-gap') {
    throw new ConeRecordError('Captured worldline derivation has a torn causal gap', { code: E_DERIVATION_CAUSAL_GAP, context: { lane } });
  }
  if (assessment.dotMembership === 'missing-evidence') {
    throw new ConeRecordError('Captured worldline derivation lacks historical dot evidence', { code: E_DERIVATION_DOT_MISSING_EVIDENCE, context: { lane } });
  }
}
