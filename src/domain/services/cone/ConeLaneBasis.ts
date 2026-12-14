import type PatchEntry from '../../artifacts/PatchEntry.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type ConePatchFeedPort from '../../../ports/ConePatchFeedPort.ts';
import type ConeRecordStorePort from '../../../ports/ConeRecordStorePort.ts';
import type CapturedConeBasis from './CapturedConeBasis.ts';
import type ConeBasis from './ConeBasis.ts';
import ConeContendedObstruction from './ConeContendedObstruction.ts';
import ConeWritePremise from './ConeWritePremise.ts';
import type ConeBasisHead from './ConeBasisHead.ts';
import type ConeBasisScope from './ConeBasisScope.ts';
import ConeIngest, { CONE_INGEST_ATTEMPTS } from './ConeIngest.ts';
import ConeIngestAdvanced from './ConeIngestAdvanced.ts';
import ConeIngestCurrent from './ConeIngestCurrent.ts';
import type ConeIngestOutcome from './ConeIngestOutcome.ts';
import ConeObstruction from './ConeObstruction.ts';
import ConeReader from './ConeReader.ts';
import type ConeTipSource from './ConeTipSource.ts';
import ConeWriterDeletedObstruction from './ConeWriterDeletedObstruction.ts';
import LaneConeScope from './LaneConeScope.ts';
import StrandBaseConeScope from './StrandBaseConeScope.ts';
import StrandConeScope from './StrandConeScope.ts';
import type StoredConeBasis from './StoredConeBasis.ts';
import type { AcquisitionAndExtensionGuardOptions } from './recovery/AcquisitionAndExtensionGuard.ts';
import CurrentObservationAcquirer from './recovery/CurrentObservationAcquirer.ts';
import {
  firstMissingFrontierWriter,
  firstMissingTipWriter,
} from './recovery/CurrentObservationDeltaFold.ts';
import type ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';

/** The cone's ports, and the owned-reference admission its folds run (#819, F-8; the production policy when absent). */
type ConePorts = { readonly store: ConeRecordStorePort; readonly feed: ConePatchFeedPort; readonly admission?: ReferenceAdmissionPolicy };

/**
 * One Lane's internal cone basis for read and write integration (#1039):
 * a worldline Lane's own basis, or a strand Lane's pinned base with the
 * strand's own patches folded on top.
 *
 * `advance()` folds every patch new since the published frontier and answers
 * the basis that results, or the obstruction that stopped it; a basis with
 * nothing published yet starts from its scope's seed, so nothing has to be
 * prepared first. `foldCommitted()` keeps this clone's own writes folded at
 * commit time. `capture()` advances and asks the store to retain the result
 * under its cache policy. This is not repository-lifetime Coordinate retention.
 */
export default class ConeLaneBasis {
  readonly lane: string;
  readonly reader: ConeReader;
  readonly #store: ConeRecordStorePort;
  readonly #feed: ConePatchFeedPort;
  readonly #scope: ConeBasisScope;
  readonly #ingest: ConeIngest;
  readonly #acquirer: CurrentObservationAcquirer;
  readonly #head: ConeBasisHead;

  constructor(options: ConePorts & { readonly scope: ConeBasisScope }) {
    this.lane = options.scope.head.lane;
    this.reader = new ConeReader(options.store);
    this.#store = options.store;
    this.#feed = options.feed;
    this.#scope = options.scope;
    this.#head = options.scope.head;
    const shared = {
      store: options.store, feed: options.feed, scope: options.scope,
      ...(options.admission === undefined ? {} : { admission: options.admission }),
    };
    this.#ingest = new ConeIngest(shared);
    this.#acquirer = new CurrentObservationAcquirer(shared);
    Object.freeze(this);
  }

  /** A worldline Lane's basis: every writer chain of the lane. */
  static ofLane(options: ConePorts & { readonly lane: string }): ConeLaneBasis {
    return new ConeLaneBasis({ ...options, scope: new LaneConeScope(options.lane) });
  }

  /** The lane basis a strand was forked from, pinned at the strand's base frontier. */
  static ofStrandBase(options: ConePorts & {
    readonly lane: string;
    readonly strandId: string;
    readonly baseFrontier: ReadonlyMap<string, string>;
  }): ConeLaneBasis {
    const { lane, strandId } = options;
    return new ConeLaneBasis({ ...portsOf(options), scope: new StrandBaseConeScope({ lane, strandId, frontier: options.baseFrontier }) });
  }

  /**
   * A strand Lane's basis: its pinned `base`, plus the strand's own writer
   * chains up to the tips `tips` supplies.
   */
  static ofStrand(options: ConePorts & {
    readonly strandId: string;
    readonly tips: ConeTipSource;
    readonly base: ConeLaneBasis;
  }): ConeLaneBasis {
    const { strandId, tips, base } = options;
    return new ConeLaneBasis({ ...portsOf(options), scope: new StrandConeScope({ lane: base.lane, strandId, tips, base }) });
  }

  /** Advances to the writers' tips and answers the resulting basis. */
  async advance(): Promise<ConeBasis | ConeObstruction> {
    return (await this.refresh()).settled();
  }

  /** Acquires a certified current-read basis bracketed by two matching monotone passes (`T_1 === T_2`, #1484). */
  async acquireCurrentObservation(options?: AcquisitionAndExtensionGuardOptions): Promise<ConeBasis | ConeObstruction> {
    const acquired = await this.#acquirer.acquire(options);
    return acquired instanceof ConeObstruction ? acquired : acquired.basis;
  }

  /** Acquires and stores a certified current-read basis for Coordinate retention (#1484). */
  async acquireRetainedCurrentObservation(
    options?: AcquisitionAndExtensionGuardOptions,
  ): Promise<StoredConeBasis | ConeObstruction> {
    return await this.#acquirer.acquireRetained(options);
  }

  /** Stores the exact authorized basis for custody even if its publication lost a race. */
  async storedCapture(capture: CapturedConeBasis): Promise<StoredConeBasis | ConeObstruction> {
    const basis = await this.advanceCaptured(capture);
    return basis instanceof ConeObstruction ? basis : await this.#store.storeBasis(basis);
  }

  /** Advances to a traversal's captured metadata without refreshing its tips; refuses worldline writer deletion or rollback (#1484). */
  async advanceCaptured(capture: CapturedConeBasis): Promise<ConeBasis | ConeObstruction> {
    const obstructed = await this.#capturedWorldlineObstruction(capture);
    if (obstructed !== null) {
      return obstructed;
    }
    return await this.#ingest.advanceCaptured(capture);
  }

  async #capturedWorldlineObstruction(capture: CapturedConeBasis): Promise<ConeObstruction | null> {
    if (!(this.#scope instanceof LaneConeScope)) {
      return null;
    }
    const tips = capture.writerTips();
    const liveTips = await this.#feed.writerTips(this.lane);
    const seed = await this.#readCapturedSeed(capture.seedRevision);
    const missing = missingCapturedWriter(seed, tips, liveTips);
    if (missing !== null) {
      return new ConeWriterDeletedObstruction(this.lane, missing);
    }
    return await this.#capturedWorldlineDiverged(seed, tips, liveTips);
  }

  async #readCapturedSeed(seedRevision: string | null): Promise<StoredConeBasis | null> {
    return seedRevision === null ? null : await this.#store.readBasisAt(this.#head, seedRevision);
  }

  async #capturedWorldlineDiverged(
    seed: StoredConeBasis | null,
    tips: ReadonlyMap<string, string>,
    liveTips: ReadonlyMap<string, string>,
  ): Promise<ConeObstruction | null> {
    const fromSeed = seed === null ? null : await this.#verifyTipRanges(seedAdvanceRanges(seed, tips));
    return fromSeed ?? await this.#verifyTipRanges(tipAdvanceRanges(tips, liveTips));
  }

  async #verifyTipRanges(
    ranges: readonly { readonly writerId: string; readonly fromSha: string; readonly toSha: string }[],
  ): Promise<ConeObstruction | null> {
    for (const range of ranges) {
      const diverged = await this.#feed.verifyAncestry(this.lane, range.writerId, {
        fromSha: range.fromSha,
        toSha: range.toSha,
      });
      if (diverged !== null) {
        return diverged;
      }
    }
    return null;
  }

  /**
   * Advances to the writers' tips and answers what the advance did: the
   * patches it folded, that the basis was already current, or the
   * obstruction that stopped it. The bounded basis repair reports it.
   */
  async refresh(): Promise<ConeIngestOutcome> {
    return await this.#ingest.advance();
  }

  /**
   * Advances like `advance()` and requests retention under the store's policy.
   * The Git adapter uses a bounded basis cache; it can evict earlier captures.
   * Repository-lifetime Coordinates require a separate retention path.
   */
  async capture(): Promise<ConeBasis | ConeObstruction> {
    const outcome = await this.refresh();
    const stored = publishedBasis(outcome);
    if (stored !== null) {
      await this.#store.retainBasis(this.lane, stored);
    }
    return outcome.settled();
  }

  /**
   * Advances like `advance()` without retaining anything, and answers how to
   * retain the basis it settled on later, once a caller knows it needs it
   * (an entity admission inventory page that leaves a continuation).
   */
  async advanceRetainable(): Promise<{ readonly basis: ConeBasis | ConeObstruction; readonly retain: () => Promise<void> }> {
    const outcome = await this.refresh();
    const stored = publishedBasis(outcome);
    return {
      basis: outcome.settled(),
      retain: async () => {
        if (stored !== null) {
          await this.#store.retainBasis(this.lane, stored);
        }
      },
    };
  }

  /**
   * Advances like `advance()` and also answers the basis the lane held before
   * this advance: what this clone had folded, and its Observations had read,
   * when the call began (#1039, conflict visibility).
   */
  async advanceObserved(): Promise<{ readonly from: ConeBasis; readonly basis: ConeBasis } | ConeObstruction> {
    const outcome = await this.refresh();
    if (outcome instanceof ConeIngestAdvanced) {
      return { from: outcome.from, basis: outcome.stored.basis };
    }
    const settled = outcome.settled();
    return settled instanceof ConeObstruction ? settled : { from: settled, basis: settled };
  }

  /**
   * Fixes the one published basis a write reads its premises from (#1051). A clone
   * with nothing folded publishes its empty basis, since custody retains a stored tree.
   */
  async writePremise(): Promise<ConeWritePremise | ConeObstruction> {
    for (let attempt = 0; attempt < CONE_INGEST_ATTEMPTS; attempt += 1) {
      const premise = await this.#attemptPremise();
      if (premise !== null) {
        return premise;
      }
    }
    return new ConeContendedObstruction(this.lane, CONE_INGEST_ATTEMPTS);
  }

  async #attemptPremise(): Promise<ConeWritePremise | ConeObstruction | null> {
    const outcome = await this.refresh();
    const settled = outcome.settled();
    if (settled instanceof ConeObstruction) {
      return settled;
    }
    const stored = publishedBasis(outcome) ?? await this.#store.publishBasis(this.#head, settled, null);
    if (stored === null) {
      return null;
    }
    const from = outcome instanceof ConeIngestAdvanced ? outcome.from : settled;
    return new ConeWritePremise({ from, stored, reader: this.reader });
  }

  /** The bases this lane's captures retained, oldest first. */
  async retainedBases(): Promise<readonly ConeBasis[]> {
    return (await this.#store.readRetainedBases(this.lane)).map((stored) => stored.basis);
  }

  /** Folds a patch this clone just committed on top of `parentSha`. */
  async foldCommitted(entry: PatchEntry, parentSha: string | null): Promise<ConeBasis | ConeObstruction> {
    return (await this.#ingest.foldCommitted(entry, parentSha)).settled();
  }
}

/**
 * The published basis an outcome settled on, or null for an obstruction or
 * for a scope seed nothing is published under yet (an empty basis, or a
 * strand's base, which its own pin already keeps reachable).
 */
function publishedBasis(outcome: ConeIngestOutcome): StoredConeBasis | null {
  if (outcome instanceof ConeIngestAdvanced) {
    return outcome.stored;
  }
  return outcome instanceof ConeIngestCurrent ? outcome.stored : null;
}

/** Only the ports and admission of `options`, without the caller's scope fields. */
function portsOf(options: ConePorts): ConePorts {
  return { store: options.store, feed: options.feed, ...(options.admission === undefined ? {} : { admission: options.admission }) };
}

function missingCapturedWriter(
  seed: StoredConeBasis | null,
  tips: ReadonlyMap<string, string>,
  liveTips: ReadonlyMap<string, string>,
): string | null {
  return firstMissingFrontierWriter(seed?.basis.frontier, tips) ?? firstMissingTipWriter(tips, liveTips);
}

type CapturedAncestryRange = Readonly<{
  readonly writerId: string;
  readonly fromSha: string;
  readonly toSha: string;
}>;

function seedAdvanceRanges(seed: StoredConeBasis, tips: ReadonlyMap<string, string>): readonly CapturedAncestryRange[] {
  const ranges: CapturedAncestryRange[] = [];
  for (const [writerId, pos] of seed.basis.frontier.entries()) {
    const capturedSha = tips.get(writerId);
    if (capturedSha !== undefined && capturedSha !== pos.sha) {
      ranges.push({ writerId, fromSha: pos.sha, toSha: capturedSha });
    }
  }
  return ranges;
}

function tipAdvanceRanges(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): readonly CapturedAncestryRange[] {
  const ranges: CapturedAncestryRange[] = [];
  for (const [writerId, beforeSha] of before) {
    const afterSha = after.get(writerId);
    if (afterSha !== undefined && afterSha !== beforeSha) {
      ranges.push({ writerId, fromSha: beforeSha, toSha: afterSha });
    }
  }
  return ranges.sort((left, right) => compareStrings(left.writerId, right.writerId));
}
