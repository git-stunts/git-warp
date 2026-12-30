import ContentAddressableStore, {
  type AssetCapability,
  type BundleCapability,
  type CacheCapability,
  type ExpiringSetCapability,
  type PublicationCapability,
  type ReservationCapability,
} from '@git-stunts/git-cas';
import {
  buildConeDerivationsPrefix,
  buildConeHeadRef,
  buildConeRetainedRef,
  buildLaneConePrefix,
} from '../../domain/utils/ConeRefLayout.ts';
import type AssetStoragePort from '../../ports/AssetStoragePort.ts';
import type ClockPort from '../../ports/ClockPort.ts';
import type CryptoPort from '../../ports/CryptoPort.ts';
import type LoggerPort from '../../ports/LoggerPort.ts';
import type RandomPort from '../../ports/RandomPort.ts';
import type RuntimeStorageProviderPort from '../../ports/RuntimeStorageProviderPort.ts';
import type {
  RuntimeStorageRequest,
  RuntimeStorageServices,
} from '../../ports/RuntimeStorageProviderPort.ts';
import GitCasAssetStorageAdapter from './GitCasAssetStorageAdapter.ts';
import GitCasAuditLogAdapter from './GitCasAuditLogAdapter.ts';
import GitCasStrandStoreAdapter from './GitCasStrandStoreAdapter.ts';
import GitCasIntentStoreAdapter from './GitCasIntentStoreAdapter.ts';
import GitCasMaterializationStoreAdapter, {
  type GitCasMaterializationFacade,
} from './GitCasMaterializationStoreAdapter.ts';
import type CasContentEncryptionPolicy from './CasContentEncryptionPolicy.ts';
import { CborCheckpointStoreAdapter } from './CborCheckpointStoreAdapter.ts';
import { CborIndexStoreAdapter } from './CborIndexStoreAdapter.ts';
import { CborPatchJournalAdapter } from './CborPatchJournalAdapter.ts';
import GitCasTrieStoreAdapter from './GitCasTrieStoreAdapter.ts';
import GitTrustChainAdapter from './GitTrustChainAdapter.ts';
import BoundedGitCasCborCodec from './BoundedGitCasCborCodec.ts';
import type { GitPlumbing } from './gitErrorClassification.ts';
import LoggerObservabilityBridge from './LoggerObservabilityBridge.ts';
import type GitTimelineHistoryAdapter from './GitTimelineHistoryAdapter.ts';
import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import GitCasSyncReplayProtectionAdapter from './GitCasSyncReplayProtectionAdapter.ts';
import GitCasSeekCursorStoreAdapter from './GitCasSeekCursorStoreAdapter.ts';
import type SeekCursorStorePort from '../../ports/SeekCursorStorePort.ts';
import GitCasMaterializationCacheDiagnosticsAdapter, {
  type GitCasMaterializationCacheDiagnosticsFacade,
} from './GitCasMaterializationCacheDiagnosticsAdapter.ts';
import GitAllocationFloorStoreAdapter from './GitAllocationFloorStoreAdapter.ts';
import GitMigrationProvenanceAdapter from './GitMigrationProvenanceAdapter.ts';
import GitDotRepairStoreAdapter from './GitDotRepairStoreAdapter.ts';
import SubstrateVersionGate from './SubstrateVersionGate.ts';
import FrontierDerivationService from '../../domain/services/cone/recovery/FrontierDerivationService.ts';
import ReferenceAdmissionPolicy from '../../domain/services/ReferenceAdmissionPolicy.ts';
import HistoricalBasisResolver, {
  type HistoricalBasisCustody,
} from '../../domain/services/cone/recovery/HistoricalBasisResolver.ts';
import HistoricalConeReadExecutor, {
  type HistoricalConeReadExecutorOptions,
} from '../../domain/services/read/HistoricalConeReadExecutor.ts';
import type WarpAccessPort from '../../ports/WarpAccessPort.ts';
import GitBasisRefPublication from './GitBasisRefPublication.ts';
import GitConeDerivationPromoter from './GitConeDerivationPromoter.ts';
import GitConePatchFeedAdapter from './GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter from './GitConeRecordStoreAdapter.ts';
import { LOCAL_REF_PREFIX } from '../../domain/utils/LocalRefLayout.ts';
import { REF_PREFIX } from '../../domain/utils/RefLayout.ts';
import { DEFAULT_COMMIT_MESSAGE_CODEC } from './TrailerCommitMessageCodecAdapter.ts';

/** Ref families git-cas may publish under: lane refs, and clone-local in-flight state (#1078). */
export const WARP_APPLICATION_REF_PREFIXES: readonly string[] = Object.freeze([`${REF_PREFIX}/`, `${LOCAL_REF_PREFIX}/`]);

type GitCasPolicy = {
  execute<T>(operation: () => Promise<T>): Promise<T>;
};

export type GitCasFacade = Pick<
  ContentAddressableStore,
  | 'createTree'
  | 'readManifest'
  | 'restore'
  | 'restoreStream'
  | 'store'
> & {
  readonly assets: Pick<AssetCapability, 'put' | 'adopt' | 'open'>;
  readonly bundles: Pick<
    BundleCapability,
    'getMemberReference' | 'putOrdered' | 'iterateMemberReferences'
  >;
  readonly caches: GitCasMaterializationFacade['caches']
    & GitCasMaterializationCacheDiagnosticsFacade['caches'];
  readonly pages: GitCasMaterializationFacade['pages'];
  readonly workspaces: GitCasMaterializationFacade['workspaces'];
  readonly expiringSets: Pick<ExpiringSetCapability, 'open'>;
  readonly publications: Pick<PublicationCapability, 'commit'>;
  /** Optional so narrow test facades need not implement custody. */
  readonly reservations?: ReservationCapability;
};

/** The git-cas capabilities observation custody composes directly. */
export type ObservationStorage = {
  readonly reservations: ReservationCapability;
  readonly publications: GitCasFacade['publications'];
  readonly assets: GitCasFacade['assets'];
};

export type GitCasRepositoryAdapterOptions = {
  readonly plumbing: GitPlumbing;
  readonly history: GitTimelineHistoryAdapter;
  /**
   * Time for every git-cas stamp and expiry in this repository. When `cas` is
   * given, its owner must build that store on this same clock.
   */
  readonly clock: ClockPort;
  readonly policy?: GitCasPolicy;
  readonly logger?: LoggerPort;
  /**
   * A prebuilt git-cas store, for tests. Build it with BoundedGitCasCborCodec: a store with git-cas's own
   * codec (createCbor) decodes peer manifests and bundle descriptors without git-warp's CBOR bounds (#1186).
   */
  readonly cas?: GitCasFacade;
  readonly contentEncryption?: CasContentEncryptionPolicy;
};

/** Repository-scoped adapter for every git-cas-backed WARP service. */
/** Runtime storage services with the concrete adapters a substrate migration reads through. */
export type MigrationStorageServices = RuntimeStorageServices & {
  readonly materializations: GitCasMaterializationStoreAdapter;
  readonly checkpoints: CborCheckpointStoreAdapter;
  readonly strands: GitCasStrandStoreAdapter;
  readonly allocationFloors: GitAllocationFloorStoreAdapter;
  readonly patchJournal: CborPatchJournalAdapter;
};

export default class GitCasRepositoryAdapter implements RuntimeStorageProviderPort {
  private readonly _plumbing: GitPlumbing;
  private readonly _history: GitTimelineHistoryAdapter;
  private readonly _cas: GitCasFacade;
  private readonly _closeCas: (() => Promise<void>) | null;
  private readonly _cbor = new BoundedGitCasCborCodec();
  private readonly _clockMs: () => number;
  private readonly _contentEncryption: CasContentEncryptionPolicy | undefined;
  private readonly _substrateVersionGate: SubstrateVersionGate;
  private readonly _materializations = new Set<GitCasMaterializationStoreAdapter>();
  private readonly _seekCursors = new Map<string, SeekCursorStorePort>();
  private _closePromise: Promise<void> | null = null;
  private _closed = false;

  constructor(options: GitCasRepositoryAdapterOptions) {
    this._plumbing = options.plumbing;
    this._history = options.history;
    const { clock } = options;
    this._clockMs = () => clock.nowMs();
    if (options.cas === undefined) {
      // createCbor with git-warp's bounded CBOR codec in place of git-cas's own (#1186).
      const cas = new ContentAddressableStore({
        plumbing: options.plumbing,
        clock: { now: () => new Date(clock.nowMs()) },
        codec: this._cbor,
        chunking: { strategy: 'cdc' },
        applicationRefPrefixes: [...WARP_APPLICATION_REF_PREFIXES],
        ...(options.policy === undefined ? {} : { policy: options.policy }),
        ...(options.logger === undefined
          ? {}
          : { observability: new LoggerObservabilityBridge(options.logger) }),
      });
      this._cas = cas;
      this._closeCas = async () => await cas.close();
    } else {
      this._cas = options.cas;
      this._closeCas = null;
    }
    this._contentEncryption = options.contentEncryption;
    this._substrateVersionGate = new SubstrateVersionGate(this._history, DEFAULT_COMMIT_MESSAGE_CODEC);
  }

  async createRuntimeStorageServices(request: RuntimeStorageRequest): Promise<RuntimeStorageServices> {
    this._assertOpen();
    await this._substrateVersionGate.ensure(request.timelineName);
    return this._createServices(request);
  }

  /**
   * Storage services for a substrate migration. They skip the substrate gate
   * because the migration itself moves the marker; nothing else may use them.
   */
  createMigrationStorageServices(request: RuntimeStorageRequest): MigrationStorageServices {
    this._assertOpen();
    return this._createServices(request);
  }

  /** Opens persistence for an explicit rebuild without loading a saved basis into RuntimeHost. */
  async createBasisRebuildServices(request: RuntimeStorageRequest): Promise<MigrationStorageServices> {
    this._assertOpen();
    await this._substrateVersionGate.ensure(request.timelineName);
    return this._createServices(request);
  }

  /** Opens frontier-relative derivation, strict dominance promotion, and O(1) historical read services for a lane (#1479, #1484). */
  async createConeDerivationServices(
    request: RuntimeStorageRequest & { readonly random: RandomPort; readonly custody?: HistoricalBasisCustody },
  ): Promise<Readonly<{
    readonly derivation: FrontierDerivationService;
    readonly promoter: GitConeDerivationPromoter;
    readonly store: GitConeRecordStoreAdapter;
    readonly feed: GitConePatchFeedAdapter;
    readonly historicalBasis: HistoricalBasisResolver;
    readonly openHistoricalReader: (access: Pick<WarpAccessPort, 'authorizeRead'>, options?: Pick<HistoricalConeReadExecutorOptions, 'createId' | 'openContent'>) => HistoricalConeReadExecutor;
  }>> {
    this._assertOpen();
    await this._substrateVersionGate.ensure(request.timelineName);
    const services = this._createServices(request);
    const store = new GitConeRecordStoreAdapter({ history: this._history, codec: request.codec, random: request.random });
    const feed = new GitConePatchFeedAdapter({
      history: this._history, journal: services.patchJournal, commitMessageCodec: request.commitMessageCodec,
    });
    const derivation = new FrontierDerivationService({
      lane: request.timelineName, store, feed,
      admission: ReferenceAdmissionPolicy.CURRENT,
      anchorDerivation: async (id, stored) => await store.anchorDerivation(request.timelineName, id, stored),
    });
    const promoter = new GitConeDerivationPromoter({
      history: this._history, store, checkpoints: services.checkpoints,
      publication: new GitBasisRefPublication(this._history),
    });
    const historical = this._historicalConeServices(request.timelineName, store, request.custody);
    return Object.freeze({ derivation, promoter, store, feed, ...historical });
  }

  private _historicalConeServices(
    lane: string,
    store: GitConeRecordStoreAdapter,
    custody?: HistoricalBasisCustody,
  ): Readonly<{
    readonly historicalBasis: HistoricalBasisResolver;
    readonly openHistoricalReader: (
      access: Pick<WarpAccessPort, 'authorizeRead'>,
      options?: Pick<HistoricalConeReadExecutorOptions, 'createId' | 'openContent'>,
    ) => HistoricalConeReadExecutor;
  }> {
    const historicalBasis = new HistoricalBasisResolver({
      lane, store,
      ...(custody === undefined ? {} : { custody }),
      readDerivationRef: async (ref) => await this._history.readRef(ref),
      verifyLaneRevision: async (targetLane, revision) => await this._verifyLaneRevision(store, targetLane, revision),
    });
    const openHistoricalReader = (
      access: Pick<WarpAccessPort, 'authorizeRead'>,
      options?: Pick<HistoricalConeReadExecutorOptions, 'createId' | 'openContent'>,
    ): HistoricalConeReadExecutor => new HistoricalConeReadExecutor({
      graph: lane, store, access, resolver: historicalBasis, admission: ReferenceAdmissionPolicy.CURRENT,
      ...optionalHistoricalReaderFields(options),
    });
    return { historicalBasis, openHistoricalReader };
  }

  private async _verifyLaneRevision(
    store: GitConeRecordStoreAdapter,
    targetLane: string,
    revision: string,
  ): Promise<boolean> {
    const targets = await this._history.readRefTargets(buildLaneConePrefix(targetLane));
    const headRef = buildConeHeadRef(targetLane);
    const derivationsPrefix = buildConeDerivationsPrefix(targetLane);
    for (const [ref, oid] of targets) {
      if (oid === revision && isWorldlineBasisRef(ref, headRef, derivationsPrefix)) {
        return true;
      }
    }
    if (!targets.has(buildConeRetainedRef(targetLane))) { return false; }
    return await store.hasRetainedRevision(targetLane, revision);
  }

  /** The git-cas capabilities observation custody composes directly. */
  observationStorage(): ObservationStorage {
    this._assertOpen();
    const { reservations, publications, assets } = this._cas;
    if (reservations === undefined) {
      throw new AdapterValidationError('This git-cas facade has no reservation capability');
    }
    return { reservations, publications, assets };
  }

  private _createServices(request: RuntimeStorageRequest): MigrationStorageServices {
    const content = this._createContentStorage();
    const materializations = this._createMaterializationStore(request);
    this._materializations.add(materializations);
    return Object.freeze({
      content,
      auditLog: this._createAuditLog(content),
      strands: this._createStrandStore(content),
      intents: this._createIntentStore(request, content),
      patchJournal: this._createPatchJournal(request, content),
      allocationFloors: new GitAllocationFloorStoreAdapter({ history: this._history, graphName: request.timelineName }),
      allocationProvenance: new GitMigrationProvenanceAdapter({ history: this._history, graphName: request.timelineName }),
      dotRepairs: new GitDotRepairStoreAdapter({ history: this._history, graphName: request.timelineName }),
      checkpoints: this._createCheckpointStore(request),
      indexes: this._createIndexStore(request, content),
      materializations,
      materializationCacheDiagnostics: this._createMaterializationCacheDiagnostics(request),
      syncReplayProtection: new GitCasSyncReplayProtectionAdapter({
        cas: this._cas,
        graphName: request.timelineName,
        wallClockMs: this._clockMs,
      }),
      trie: new GitCasTrieStoreAdapter({ cas: this._cas }),
    });
  }

  private _createMaterializationCacheDiagnostics(
    request: RuntimeStorageRequest,
  ): GitCasMaterializationCacheDiagnosticsAdapter {
    return new GitCasMaterializationCacheDiagnosticsAdapter({
      cas: this._cas,
      codec: request.codec,
      crypto: request.crypto,
      laneName: request.timelineName,
      wallClockMs: this._clockMs,
    });
  }

  async createSeekCursorStore(timelineName: string): Promise<SeekCursorStorePort> {
    this._assertOpen();
    await this._substrateVersionGate.ensure(timelineName);
    const existing = this._seekCursors.get(timelineName);
    if (existing !== undefined) {
      return existing;
    }
    const created = new GitCasSeekCursorStoreAdapter({
      cas: {
        caches: this._cas.caches as Pick<CacheCapability, 'open'>,
        pages: this._cas.pages,
      },
      graphName: timelineName,
      wallClockMs: this._clockMs,
    });
    this._seekCursors.set(timelineName, created);
    return created;
  }

  async prepareFreshTimeline(timelineName: string): Promise<void> {
    this._assertOpen();
    await this._substrateVersionGate.ensure(timelineName);
  }

  private _createAuditLog(content: AssetStoragePort): GitCasAuditLogAdapter {
    return new GitCasAuditLogAdapter({
      history: this._history,
      cas: this._cas,
      assets: content,
    });
  }

  private _createStrandStore(content: AssetStoragePort): GitCasStrandStoreAdapter {
    return new GitCasStrandStoreAdapter({
      history: this._history,
      cas: this._cas,
      assets: content,
    });
  }

  private _createIntentStore(
    request: RuntimeStorageRequest,
    content: AssetStoragePort,
  ): GitCasIntentStoreAdapter {
    return new GitCasIntentStoreAdapter({
      history: this._history,
      cas: this._cas,
      assets: content,
      codec: request.codec,
    });
  }

  private _createCheckpointStore(
    request: RuntimeStorageRequest,
  ): CborCheckpointStoreAdapter {
    return new CborCheckpointStoreAdapter({
      codec: request.codec,
      crypto: request.crypto,
      commitMessageCodec: request.commitMessageCodec,
      history: this._history,
      cas: this._cas,
    });
  }

  private _createPatchJournal(
    request: RuntimeStorageRequest,
    content: AssetStoragePort
  ): CborPatchJournalAdapter {
    return new CborPatchJournalAdapter({
      assetStorage: content,
      cas: this._cas,
      codec: request.codec,
      commitReader: this._history,
      commitMessageCodec: request.commitMessageCodec,
      encrypted: this._contentEncryption?.enabled ?? false,
      graph: request.timelineName,
    });
  }

  private _createIndexStore(
    request: RuntimeStorageRequest,
    content: AssetStoragePort,
  ): CborIndexStoreAdapter {
    return new CborIndexStoreAdapter({
      codec: request.codec,
      assetStorage: content,
      cas: this._cas,
    });
  }

  private _createMaterializationStore(
    request: RuntimeStorageRequest,
  ): GitCasMaterializationStoreAdapter {
    const materializations = new GitCasMaterializationStoreAdapter({
      cas: this._cas,
      codec: request.codec,
      crypto: request.crypto,
      laneName: request.timelineName,
      onClose: () => this._materializations.delete(materializations),
    });
    return materializations;
  }

  createTrustChain(crypto: CryptoPort): GitTrustChainAdapter {
    this._assertOpen();
    return new GitTrustChainAdapter({
      cas: this._cas,
      cbor: this._cbor,
      plumbing: this._plumbing,
      crypto,
    });
  }

  private _createContentStorage(): GitCasAssetStorageAdapter {
    return new GitCasAssetStorageAdapter({
      cas: this._cas,
      ...(this._contentEncryption === undefined
        ? {}
        : { contentEncryption: this._contentEncryption }),
    });
  }

  /** Releases repository-scoped local resources without changing retained data. */
  close(): Promise<void> {
    this._closed = true;
    this._closePromise ??= this._close();
    return this._closePromise;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  private async _close(): Promise<void> {
    const materializationResults = await Promise.allSettled(
      [...this._materializations].map(async (materializations) => await materializations.close()),
    );
    this._materializations.clear();
    const failures = materializationResults
      .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
      .map((result) => result.reason as unknown);

    if (this._closeCas !== null) {
      try {
        await this._closeCas();
      } catch (error) {
        failures.push(error);
      }
    }

    if (failures.length > 0) {
      throw new AggregateError(failures, 'Git CAS repository storage failed to close cleanly');
    }
  }

  private _assertOpen(): void {
    if (this._closed) {
      throw new AdapterValidationError('Git CAS repository storage is closed');
    }
  }
}

function isWorldlineBasisRef(ref: string, headRef: string, derivationsPrefix: string): boolean {
  return ref === headRef || ref.startsWith(derivationsPrefix);
}

function optionalHistoricalReaderFields(
  options?: Pick<HistoricalConeReadExecutorOptions, 'createId' | 'openContent'>,
): Pick<HistoricalConeReadExecutorOptions, 'createId' | 'openContent'> {
  return {
    ...(options?.createId === undefined ? {} : { createId: options.createId }),
    ...(options?.openContent === undefined ? {} : { openContent: options.openContent }),
  };
}
