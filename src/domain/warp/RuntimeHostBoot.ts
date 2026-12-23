import { validateGraphName } from '../utils/RefLayout.ts';
import { assertOrdinaryWriterId } from '../utils/WriterId.ts';
import { AuditReceiptService } from '../services/audit/AuditReceiptService.ts';
import MaterializedViewService from '../services/MaterializedViewService.ts';
import StateHashService from '../services/state/StateHashService.ts';
import StateSession from '../orset/session/StateSession.ts';
import TrieGeometry from '../orset/trie/TrieGeometry.ts';
import TrieMaterializationReader from '../materialization/TrieMaterializationReader.ts';
import WarpError from '../errors/WarpError.ts';
import {
  buildEffectPipeline,
  normalizeTrustConfig,
  type TrustMode,
  type NormalizedTrustConfig,
} from '../runtimeHelpers.ts';
import {
  resolveConfiguredCodec,
  resolveConfiguredCommitMessageCodec,
  resolveConfiguredCrypto,
  resolveConfiguredRandom,
  resolveConfiguredClock,
  resolveConfiguredOperationPolicy,
  resolveConfiguredRuntimeStorage,
  resolveConfiguredSyncHttpClient,
  resolveConfiguredTrustCrypto,
} from './RuntimeHostPortResolvers.ts';

import type { CorePersistence } from '../types/WarpPersistence.ts';
import type LoggerPort from '../../ports/LoggerPort.ts';
import type CryptoPort from '../../ports/CryptoPort.ts';
import type RandomPort from '../../ports/RandomPort.ts';
import type ClockPort from '../../ports/ClockPort.ts';
import type CodecPort from '../../ports/CodecPort.ts';
import type WarpStateCachePort from '../../ports/WarpStateCachePort.ts';
import type AssetStoragePort from '../../ports/AssetStoragePort.ts';
import type AuditLogPort from '../../ports/AuditLogPort.ts';
import type PatchJournalPort from '../../ports/PatchJournalPort.ts';
import type AllocationFloorStorePort from '../../ports/AllocationFloorStorePort.ts';
import type AllocationProvenancePort from '../../ports/AllocationProvenancePort.ts';
import type DotRepairStorePort from '../../ports/DotRepairStorePort.ts';
import type StrandStorePort from '../../ports/StrandStorePort.ts';
import type CommitMessageCodecPort from '../../ports/CommitMessageCodecPort.ts';
import type CheckpointStorePort from '../../ports/CheckpointStorePort.ts';
import type IndexStorePort from '../../ports/IndexStorePort.ts';
import type IntentStorePort from '../../ports/IntentStorePort.ts';
import type MaterializationStorePort from '../../ports/MaterializationStorePort.ts';
import type MaterializationReadPort from '../../ports/MaterializationReadPort.ts';
import type EffectSinkPort from '../../ports/EffectSinkPort.ts';
import type RuntimeStorageProviderPort from '../../ports/RuntimeStorageProviderPort.ts';
import type SchedulerPort from '../../ports/SchedulerPort.ts';
import type TrustCryptoPort from '../../ports/TrustCryptoPort.ts';
import type SyncReplayProtectionPort from '../../ports/SyncReplayProtectionPort.ts';
import type SyncHttpClientPort from '../../ports/SyncHttpClientPort.ts';
import type OperationPolicyPort from '../../ports/OperationPolicyPort.ts';
import type { EffectPipeline } from '../services/EffectPipeline.ts';
import type { ExternalizationPolicy } from '../types/ExternalizationPolicy.ts';
import GCPolicy, { type GCPolicyConfig } from '../services/GCPolicy.ts';
import type { MaterializeSessionOpener } from '../services/controllers/MaterializeSessionBridge.ts';
import ReferenceAdmissionPolicy from '../services/ReferenceAdmissionPolicy.ts';
import CheckpointPolicy, { type CheckpointPolicyConfig } from './CheckpointPolicy.ts';

type DeletePolicy = 'reject' | 'cascade' | 'warn';
const VALID_DELETE_POLICIES: ReadonlyArray<DeletePolicy> = ['reject', 'cascade', 'warn'];

export type RuntimeHostConstructionOptions = {
  persistence: CorePersistence;
  runtimeStorage: RuntimeStorageProviderPort;
  graphName: string;
  writerId: string;
  gcPolicy?: GCPolicyConfig | GCPolicy;
  checkpointPolicy: CheckpointPolicy | null;
  autoMaterialize?: boolean;
  onDeleteWithData?: DeletePolicy;
  logger?: LoggerPort;
  crypto: CryptoPort;
  random: RandomPort;
  clock: ClockPort;
  codec: CodecPort;
  trustCrypto?: TrustCryptoPort;
  stateCache?: WarpStateCachePort | null;
  audit?: boolean;
  assetStorage: AssetStoragePort;
  auditLog: AuditLogPort;
  commitMessageCodec: CommitMessageCodecPort;
  trust?: { mode?: TrustMode; pin?: string | null };
  patchJournal: PatchJournalPort;
  allocationFloors?: AllocationFloorStorePort;
  allocationProvenance?: AllocationProvenancePort;
  dotRepairs?: DotRepairStorePort;
  strandStore: StrandStorePort;
  checkpointStore: CheckpointStorePort;
  indexStore: IndexStorePort;
  intentStore: IntentStorePort;
  materializations: MaterializationStorePort;
  syncReplayProtection?: SyncReplayProtectionPort;
  materializationRead?: MaterializationReadPort;
  viewService: MaterializedViewService;
  stateHashService: StateHashService;
  auditService?: AuditReceiptService;
  effectPipeline?: EffectPipeline;
  openStateSession?: MaterializeSessionOpener;
  referenceAdmission?: ReferenceAdmissionPolicy;
  scheduler?: SchedulerPort;
  httpClient?: SyncHttpClientPort;
  operationPolicy?: OperationPolicyPort;
};

export type RuntimeHostOpenOptions = {
  persistence: CorePersistence;
  runtimeStorage?: RuntimeStorageProviderPort;
  graphName: string;
  writerId: string;
  gcPolicy?: GCPolicyConfig | GCPolicy;
  checkpointPolicy?: CheckpointPolicyConfig | CheckpointPolicy | null;
  autoMaterialize?: boolean;
  onDeleteWithData?: DeletePolicy;
  logger?: LoggerPort;
  crypto?: CryptoPort;
  random?: RandomPort;
  clock?: ClockPort;
  codec?: CodecPort;
  trustCrypto?: TrustCryptoPort;
  stateCache?: WarpStateCachePort | null;
  audit?: boolean;
  commitMessageCodec?: CommitMessageCodecPort;
  trust?: { mode?: TrustMode; pin?: string | null };
  effectPipeline?: EffectPipeline;
  effectSinks?: readonly EffectSinkPort[];
  externalizationPolicy?: ExternalizationPolicy;
  openStateSession?: MaterializeSessionOpener;
  /** Owned-reference admission for every saved state and patch this runtime admits (#819); production omits it, #821 and its tests inject an open policy. */
  referenceAdmission?: ReferenceAdmissionPolicy;
  scheduler?: SchedulerPort;
  httpClient?: SyncHttpClientPort;
  operationPolicy?: OperationPolicyPort;
};

export class WarpOpenOptions {
  readonly persistence: CorePersistence;
  readonly runtimeStorage?: RuntimeStorageProviderPort;
  readonly graphName: string;
  readonly writerId: string;
  readonly gcPolicy: GCPolicyConfig | GCPolicy;
  readonly checkpointPolicy: CheckpointPolicy | null;
  readonly autoMaterialize?: boolean;
  readonly onDeleteWithData?: DeletePolicy;
  readonly logger?: LoggerPort;
  readonly crypto?: CryptoPort;
  readonly random?: RandomPort;
  readonly clock?: ClockPort;
  readonly codec?: CodecPort;
  readonly trustCrypto?: TrustCryptoPort;
  readonly stateCache?: WarpStateCachePort | null;
  readonly audit?: boolean;
  readonly commitMessageCodec?: CommitMessageCodecPort;
  readonly trust?: { mode?: TrustMode; pin?: string | null };
  readonly effectPipeline?: EffectPipeline;
  readonly effectSinks?: readonly EffectSinkPort[];
  readonly externalizationPolicy?: ExternalizationPolicy;
  readonly openStateSession?: MaterializeSessionOpener;
  readonly referenceAdmission?: ReferenceAdmissionPolicy;
  readonly scheduler?: SchedulerPort;
  readonly httpClient?: SyncHttpClientPort;
  readonly operationPolicy?: OperationPolicyPort;

  constructor(options: RuntimeHostOpenOptions) {
    if (options.persistence === null || options.persistence === undefined) {
      throw new WarpError('persistence is required', 'E_INVALID_ARG');
    }
    validateGraphName(options.graphName);
    assertOrdinaryWriterId(options.writerId);

    this.persistence = options.persistence;
    if (options.runtimeStorage !== null && options.runtimeStorage !== undefined) {
      this.runtimeStorage = options.runtimeStorage;
    }
    this.graphName = options.graphName;
    this.writerId = options.writerId;
    this.gcPolicy = snapshotGCPolicy(options.gcPolicy);
    if (options.crypto !== undefined) { this.crypto = options.crypto; }
    if (options.random !== undefined) { this.random = options.random; }
    if (options.clock !== undefined) { this.clock = options.clock; }
    if (options.codec !== undefined) { this.codec = options.codec; }
    if (options.trustCrypto !== undefined) { this.trustCrypto = options.trustCrypto; }

    this.checkpointPolicy = normalizeCheckpointPolicy(options.checkpointPolicy);
    if (options.autoMaterialize !== undefined) {
      this.autoMaterialize = normalizeBooleanOption(
        options.autoMaterialize,
        'autoMaterialize',
        'E_AUTO_MATERIALIZE_TYPE',
      );
    }
    if (options.onDeleteWithData !== undefined) {
      this.onDeleteWithData = normalizeDeletePolicy(options.onDeleteWithData);
    }
    if (options.logger !== undefined) { this.logger = options.logger; }
    if (options.stateCache !== undefined) { this.stateCache = options.stateCache; }
    if (options.audit !== undefined) {
      this.audit = normalizeBooleanOption(options.audit, 'audit', 'E_AUDIT_TYPE');
    }
    if (options.commitMessageCodec !== undefined) { this.commitMessageCodec = options.commitMessageCodec; }
    if (options.trust !== undefined) {
      this.trust = Object.freeze(normalizeTrustConfig(options.trust));
    }
    if (options.effectPipeline !== undefined) { this.effectPipeline = options.effectPipeline; }
    if (options.effectSinks !== undefined) { this.effectSinks = Object.freeze([...options.effectSinks]); }
    if (options.externalizationPolicy !== undefined) { this.externalizationPolicy = options.externalizationPolicy; }
    if (options.openStateSession !== undefined) { this.openStateSession = options.openStateSession; }
    if (options.referenceAdmission !== undefined) { this.referenceAdmission = requireReferenceAdmission(options.referenceAdmission); }
    if (options.scheduler !== undefined) { this.scheduler = options.scheduler; }
    if (options.httpClient !== undefined) { this.httpClient = options.httpClient; }
    if (options.operationPolicy !== undefined) { this.operationPolicy = options.operationPolicy; }

    Object.freeze(this);
  }

  static from(options: RuntimeHostOpenOptions | WarpOpenOptions): WarpOpenOptions {
    if (options instanceof WarpOpenOptions) {
      return options;
    }
    return new WarpOpenOptions(options);
  }

  static minimal(options: {
    persistence: CorePersistence;
    graphName?: string;
    writerId?: string;
  }): WarpOpenOptions {
    return new WarpOpenOptions({
      persistence: options.persistence,
      graphName: options.graphName ?? 'default',
      writerId: options.writerId ?? 'local',
    });
  }
}

export type RuntimeHostOpenInput = RuntimeHostOpenOptions | WarpOpenOptions;

/**
 * Auto-checkpoint cadence applied when a caller supplies no `checkpointPolicy`.
 *
 * `every` is compared against the replay depth reported by a materialize (the
 * patch count since the last checkpoint), not against writes performed by the
 * current process, so short-lived callers still compact once the backlog
 * crosses the threshold.
 *
 * Pass `checkpointPolicy: null` to disable auto-checkpointing entirely.
 */
export const DEFAULT_CHECKPOINT_POLICY: CheckpointPolicy = CheckpointPolicy.DEFAULT;

/** Only a real policy can change owned-reference admission; a look-alike object cannot open the gate. */
function requireReferenceAdmission(value: ReferenceAdmissionPolicy): ReferenceAdmissionPolicy {
  if (!(value instanceof ReferenceAdmissionPolicy)) {
    throw new WarpError('referenceAdmission must be a ReferenceAdmissionPolicy', 'E_INVALID_ARG');
  }
  return value;
}

function normalizeBooleanOption(value: boolean, label: string, code: string): boolean {
  if (typeof value !== 'boolean') {
    throw new WarpError(`${label} must be a boolean`, code);
  }
  return value;
}

function normalizeCheckpointPolicy(
  checkpointPolicy: CheckpointPolicyConfig | CheckpointPolicy | null | undefined,
): CheckpointPolicy | null {
  // An omitted policy takes the default. Auto-checkpointing is what bounds
  // replay depth, so leaving it off by default made every caller that never
  // supplied a policy replay its entire patch history on each materialize,
  // growing without limit. `null` remains the explicit opt-out for callers
  // that genuinely want no compaction.
  if (checkpointPolicy === undefined) {
    return DEFAULT_CHECKPOINT_POLICY;
  }
  if (checkpointPolicy === null) {
    return null;
  }
  return CheckpointPolicy.from(checkpointPolicy);
}

function snapshotGCPolicy(value: GCPolicyConfig | GCPolicy | undefined): GCPolicyConfig | GCPolicy {
  if (value === undefined) {
    return Object.freeze({});
  }
  if (value instanceof GCPolicy) {
    return value;
  }
  return Object.freeze({ ...value });
}

function normalizeDeletePolicy(policy: DeletePolicy): DeletePolicy {
  if (!VALID_DELETE_POLICIES.includes(policy)) {
    throw new WarpError(
      `onDeleteWithData must be one of: ${VALID_DELETE_POLICIES.join(', ')}`,
      'E_ON_DELETE_WITH_DATA_INVALID',
      { context: { got: policy, valid: VALID_DELETE_POLICIES } },
    );
  }
  return policy;
}

export type RuntimeMigrationBoundary = { _validateMigrationBoundary(): Promise<void> };

export type RuntimeBooted<T extends RuntimeMigrationBoundary> = {
  runtime: T;
  normalizedTrust: NormalizedTrustConfig;
};

export async function resolveRuntimeHostConstructionOptions(
  input: RuntimeHostOpenInput,
): Promise<{
  options: RuntimeHostConstructionOptions;
  normalizedTrust: NormalizedTrustConfig;
}> {
  const options = WarpOpenOptions.from(input);
  const {
    persistence,
    runtimeStorage,
    graphName,
    writerId,
    gcPolicy,
    checkpointPolicy,
    autoMaterialize,
    onDeleteWithData,
    logger,
    crypto,
    random,
    clock,
    codec,
    trustCrypto,
    stateCache,
    audit,
    commitMessageCodec,
    trust,
    effectPipeline,
    effectSinks,
    externalizationPolicy,
    openStateSession,
    referenceAdmission,
    scheduler,
    httpClient,
    operationPolicy,
  } = options;

  const normalizedTrust = normalizeTrustConfig(trust);

  const resolvedCommitMessageCodec = await resolveConfiguredCommitMessageCodec(commitMessageCodec);
  const resolvedCodec = await resolveConfiguredCodec(codec);
  const resolvedCrypto = await resolveConfiguredCrypto(crypto);
  const resolvedRandom = await resolveConfiguredRandom(random);
  const resolvedClock = await resolveConfiguredClock(clock);
  const resolvedTrustCrypto = await resolveConfiguredTrustCrypto(trustCrypto, normalizedTrust);
  const resolvedHttpClient = await resolveConfiguredSyncHttpClient(httpClient);
  const resolvedOperationPolicy = await resolveConfiguredOperationPolicy(operationPolicy);
  const resolvedRuntimeStorage = await resolveConfiguredRuntimeStorage(runtimeStorage);
  const storageServices = await resolvedRuntimeStorage.createRuntimeStorageServices({
    timelineName: graphName,
    codec: resolvedCodec,
    crypto: resolvedCrypto,
    commitMessageCodec: resolvedCommitMessageCodec,
    ...(logger === undefined ? {} : { logger }),
  });
  const resolvedAssetStorage = storageServices.content;

  let resolvedStateCache: WarpStateCachePort | undefined;
  if (stateCache !== undefined && stateCache !== null) {
    resolvedStateCache = stateCache;
  } else if (stateCache !== null) {
    resolvedStateCache = storageServices.stateSnapshots;
  }

  const resolvedIndexStore = storageServices.indexes;

  const resolvedStateHashService = new StateHashService({
    codec: resolvedCodec,
    crypto: resolvedCrypto,
  });

  const resolvedViewService = new MaterializedViewService({
    indexStore: resolvedIndexStore,
  });

  let resolvedAuditService: AuditReceiptService | undefined;
  if (audit === true) {
    resolvedAuditService = new AuditReceiptService({
      auditLog: storageServices.auditLog,
      graphName,
      writerId,
      codec: resolvedCodec,
      crypto: resolvedCrypto,
      ...(logger !== undefined ? { logger } : {}),
    });
    await resolvedAuditService.init();
  }

  let resolvedEffectPipeline: EffectPipeline | undefined;
  if (effectPipeline !== null && effectPipeline !== undefined) {
    resolvedEffectPipeline = effectPipeline;
  } else if (effectSinks !== null && effectSinks !== undefined && effectSinks.length > 0) {
    resolvedEffectPipeline = await buildEffectPipeline(effectSinks, externalizationPolicy);
  }

  let resolvedOpenStateSession: MaterializeSessionOpener | undefined;
  let resolvedMaterializationRead: MaterializationReadPort | undefined;
  if (openStateSession !== undefined) {
    resolvedOpenStateSession = openStateSession;
  } else if (storageServices.trie !== undefined) {
    const store = storageServices.trie;
    const geometry = TrieGeometry.default16way();
    resolvedOpenStateSession = async (roots, sessionOptions) =>
      await StateSession.open({
        nodeAliveRootOid: roots.nodeAliveRootOid,
        edgeAliveRootOid: roots.edgeAliveRootOid,
        store,
        codec: resolvedCodec,
        geometry,
        workspace: sessionOptions.workspace,
      });
    // A custom session opener owns its root encoding; pair this reader only
    // with the built-in session that shares its store and geometry.
    resolvedMaterializationRead = new TrieMaterializationReader({
      store,
      codec: resolvedCodec,
      geometry,
      indexStore: resolvedIndexStore,
    });
  }

  return {
    normalizedTrust,
    options: {
      persistence,
      runtimeStorage: resolvedRuntimeStorage,
      graphName,
      writerId,
      gcPolicy,
      checkpointPolicy,
      ...(autoMaterialize !== undefined ? { autoMaterialize } : {}),
      ...(onDeleteWithData !== undefined ? { onDeleteWithData } : {}),
      ...(logger !== undefined ? { logger } : {}),
      crypto: resolvedCrypto,
      random: resolvedRandom,
      clock: resolvedClock,
      codec: resolvedCodec,
      ...(resolvedTrustCrypto !== undefined ? { trustCrypto: resolvedTrustCrypto } : {}),
      ...(resolvedStateCache !== undefined ? { stateCache: resolvedStateCache } : {}),
      ...(audit !== undefined ? { audit } : {}),
      assetStorage: resolvedAssetStorage,
      auditLog: storageServices.auditLog,
      commitMessageCodec: resolvedCommitMessageCodec,
      ...(trust !== undefined ? { trust } : {}),
      patchJournal: storageServices.patchJournal,
      ...(storageServices.allocationFloors === undefined ? {} : { allocationFloors: storageServices.allocationFloors }),
      ...(storageServices.allocationProvenance === undefined ? {} : { allocationProvenance: storageServices.allocationProvenance }),
      ...(storageServices.dotRepairs === undefined ? {} : { dotRepairs: storageServices.dotRepairs }),
      strandStore: storageServices.strands,
      checkpointStore: storageServices.checkpoints,
      indexStore: resolvedIndexStore,
      intentStore: storageServices.intents,
      materializations: storageServices.materializations,
      ...(storageServices.syncReplayProtection === undefined
        ? {}
        : { syncReplayProtection: storageServices.syncReplayProtection }),
      ...(resolvedMaterializationRead === undefined
        ? {}
        : { materializationRead: resolvedMaterializationRead }),
      viewService: resolvedViewService,
      stateHashService: resolvedStateHashService,
      ...(resolvedAuditService !== undefined ? { auditService: resolvedAuditService } : {}),
      ...(resolvedEffectPipeline !== undefined && resolvedEffectPipeline !== null
        ? { effectPipeline: resolvedEffectPipeline }
        : {}),
      ...(resolvedOpenStateSession === undefined ? {} : { openStateSession: resolvedOpenStateSession }),
      ...(referenceAdmission === undefined ? {} : { referenceAdmission }),
      ...(scheduler === undefined ? {} : { scheduler }),
      ...(resolvedHttpClient === undefined ? {} : { httpClient: resolvedHttpClient }),
      ...(resolvedOperationPolicy === undefined ? {} : { operationPolicy: resolvedOperationPolicy }),
    },
  };
}
