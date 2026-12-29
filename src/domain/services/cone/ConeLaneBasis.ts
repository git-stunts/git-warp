import type PatchEntry from '../../artifacts/PatchEntry.ts';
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
import ConeOwnedReferenceObstruction from './ConeOwnedReferenceObstruction.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import ConeReader from './ConeReader.ts';
import type ConeTipSource from './ConeTipSource.ts';
import LaneConeScope from './LaneConeScope.ts';
import StrandBaseConeScope from './StrandBaseConeScope.ts';
import StrandConeScope from './StrandConeScope.ts';
import type StoredConeBasis from './StoredConeBasis.ts';
import SelectionDirectoryLayout from '../../retained/SelectionDirectoryLayout.ts';
import { buildConeRetainedRef } from '../../utils/ConeRefLayout.ts';
import AcquisitionAndExtensionGuard, {
  type AcquisitionAndExtensionGuardOptions,
} from './recovery/AcquisitionAndExtensionGuard.ts';
import CapturedWorldlineAcquirer from './recovery/CapturedWorldlineAcquirer.ts';
import CurrentObservationAcquirer from './recovery/CurrentObservationAcquirer.ts';
import ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';

/** The cone's ports, and the owned-reference admission its folds run (#819, F-8; the production policy when absent). */
type ConePorts = { readonly store: ConeRecordStorePort; readonly feed: ConePatchFeedPort; readonly admission?: ReferenceAdmissionPolicy; readonly directory?: SelectionDirectoryLayout };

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
  readonly directory: SelectionDirectoryLayout;
  readonly #store: ConeRecordStorePort;
  readonly #feed: ConePatchFeedPort;
  readonly #admission: ReferenceAdmissionPolicy;
  readonly #ingest: ConeIngest;
  readonly #acquirer: CurrentObservationAcquirer;
  readonly #captured: CapturedWorldlineAcquirer | null;
  readonly #head: ConeBasisHead;

  constructor(options: ConePorts & { readonly scope: ConeBasisScope }) {
    this.lane = options.scope.head.lane;
    this.directory = options.directory ?? SelectionDirectoryLayout.CURRENT;
    this.reader = new ConeReader(options.store, this.directory);
    this.#store = options.store;
    this.#feed = options.feed;
    this.#admission = options.admission ?? ReferenceAdmissionPolicy.CURRENT;
    this.#head = options.scope.head;
    const shared = {
      store: options.store, feed: options.feed, scope: options.scope, directory: this.directory, admission: this.#admission,
    };
    this.#ingest = new ConeIngest(shared);
    this.#acquirer = new CurrentObservationAcquirer(shared);
    this.#captured = options.scope instanceof LaneConeScope
      ? new CapturedWorldlineAcquirer({
        lane: this.lane, store: options.store, feed: options.feed, directory: this.directory, admission: this.#admission,
      })
      : null;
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
    const directory = options.directory ?? base.directory;
    if (directory.bucketCapacity !== base.directory.bucketCapacity) {
      throw new ConeRecordError('Strand selection directory layout does not match its base lane', {
        code: 'E_CONE_RECORD_CORRUPT',
        context: { strandCapacity: directory.bucketCapacity, baseCapacity: base.directory.bucketCapacity },
      });
    }
    return new ConeLaneBasis({ ...portsOf(options), directory, scope: new StrandConeScope({ lane: base.lane, strandId, tips, base }) });
  }

  /** Advances to the writers' tips and answers the resulting basis. */
  async advance(feed?: ConePatchFeedPort): Promise<ConeBasis | ConeObstruction> {
    return (await this.refresh(feed)).settled();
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
  async storedCapture(
    capture: CapturedConeBasis,
    options?: AcquisitionAndExtensionGuardOptions,
  ): Promise<StoredConeBasis | ConeObstruction> {
    if (this.#captured !== null) {
      return await this.#captured.acquireStored(capture, options);
    }
    const guard = new AcquisitionAndExtensionGuard(options);
    const basis = await this.#ingest.advanceCaptured(capture, guard.meterFeed(this.#feed));
    return basis instanceof ConeObstruction ? basis : await this.#store.storeBasis(basis);
  }

  /** Advances to a traversal's captured metadata without refreshing its tips; witnesses and guards captures (#1484). */
  async advanceCaptured(
    capture: CapturedConeBasis,
    options?: AcquisitionAndExtensionGuardOptions,
  ): Promise<ConeBasis | ConeObstruction> {
    if (this.#captured !== null) {
      return await this.#captured.acquire(capture, options);
    }
    const guard = new AcquisitionAndExtensionGuard(options);
    return await this.#ingest.advanceCaptured(capture, guard.meterFeed(this.#feed));
  }

  /**
   * Advances to the writers' tips and answers what the advance did: the
   * patches it folded, that the basis was already current, or the
   * obstruction that stopped it. The bounded basis repair reports it.
   */
  async refresh(feed?: ConePatchFeedPort): Promise<ConeIngestOutcome> {
    return await this.#ingest.advance(feed);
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

  /**
   * The bases this lane's captures retained, oldest first. A retained basis
   * marked as holding owned facts is refused while owned-reference admission
   * is closed (#1352), as an advance refuses a marked published basis (#1310):
   * the answer is then the obstruction for the first marked basis and no
   * basis, and the check reads no record.
   */
  async retainedBases(): Promise<readonly ConeBasis[] | ConeOwnedReferenceObstruction> {
    const bases: ConeBasis[] = [];
    for (const stored of await this.#store.readRetainedBases(this.lane)) {
      const obstruction = this.#retainedMarkObstruction(stored);
      if (obstruction !== null) {
        return obstruction;
      }
      bases.push(stored.basis);
    }
    return bases;
  }

  #retainedMarkObstruction(stored: StoredConeBasis): ConeOwnedReferenceObstruction | null {
    if (!stored.basis.ownedReferences.holdsOwnedFacts) {
      return null;
    }
    const refusal = this.#admission.markObstruction(`retained cone basis ${stored.revision} of ${buildConeRetainedRef(this.lane)}`);
    return refusal === null ? null : new ConeOwnedReferenceObstruction(refusal);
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
  return { store: options.store, feed: options.feed,
    ...(options.directory === undefined ? {} : { directory: options.directory }),
    ...(options.admission === undefined ? {} : { admission: options.admission }) };
}
