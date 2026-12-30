import RetainedReadingCodec from '../infrastructure/adapters/RetainedReadingCodec.ts';
import RetainedConeRead from '../domain/services/read/RetainedConeRead.ts';
import type StrandStorePort from '../ports/StrandStorePort.ts';
import captureGitStrandTraversal from '../infrastructure/adapters/captureGitStrandTraversal.ts';
import createOpaqueId, { type CreateOpaqueId } from '../domain/api/createOpaqueId.ts';
import GitCasAssetStorageAdapter from '../infrastructure/adapters/GitCasAssetStorageAdapter.ts';
import ObservedContentStreams from './ObservedContentStreams.ts';
import type { ContentMetadataInput } from '../domain/api/ContentMetadataInput.ts';
import type StagedContent from '../domain/api/StagedContent.ts';
import RetentionStoreOpenError from '../domain/errors/RetentionStoreOpenError.ts';
import CapturedConeBasis from '../domain/services/cone/CapturedConeBasis.ts';
import ConeBasisHead from '../domain/services/cone/ConeBasisHead.ts';
import ConeLaneBasis from '../domain/services/cone/ConeLaneBasis.ts';
import ReferenceAdmissionPolicy from '../domain/services/ReferenceAdmissionPolicy.ts';
import ContentStagingAuthority from '../domain/services/ContentStagingAuthority.ts';
import NodeIdMint from '../domain/services/NodeIdMint.ts';
import ObservationCustodyService from '../domain/services/custody/ObservationCustodyService.ts';
import ObservationSupportLimits from '../domain/services/custody/ObservationSupportLimits.ts';
import ConeReadExecutor from '../domain/services/read/ConeReadExecutor.ts';
import ConeWriteExecutor from '../domain/services/write/ConeWriteExecutor.ts';
import ConeWriteLowering from '../domain/services/write/ConeWriteLowering.ts';
import ConeWritePublisher from '../domain/services/write/ConeWritePublisher.ts';
import ConeWriteRecovery from '../domain/services/write/ConeWriteRecovery.ts';
import ConeWritePath from '../domain/services/write/ConeWritePath.ts';
import ConeWriteSettlement from '../domain/services/write/ConeWriteSettlement.ts';
import WritePublicationProbe from '../domain/services/write/WritePublicationProbe.ts';
import type WriteOutcomeRetention from '../domain/services/write/WriteOutcomeRetention.ts';
import WriterFrontierLimit from '../domain/services/write/WriterFrontierLimit.ts';
import { openRuntimeHostProduct, type RuntimeHostProduct } from '../domain/warp/RuntimeHostProduct.ts';
import EntropyObservationAttemptSource from '../infrastructure/adapters/EntropyObservationAttemptSource.ts';
import GitCasObservationCustodyAdapter from '../infrastructure/adapters/GitCasObservationCustodyAdapter.ts';
import GitCasObservationSupportAdapter from '../infrastructure/adapters/GitCasObservationSupportAdapter.ts';
import openGitStrandReadBasis from '../infrastructure/adapters/GitStrandReadBasis.ts';
import GitConePatchFeedAdapter from '../infrastructure/adapters/GitConePatchFeedAdapter.ts';
import GitConeRecordStoreAdapter from '../infrastructure/adapters/GitConeRecordStoreAdapter.ts';
import GitGeometricRepackAdapter from '../infrastructure/adapters/GitGeometricRepackAdapter.ts';
import GitReplicaIdentityAdapter from '../infrastructure/adapters/GitReplicaIdentityAdapter.ts';
import { isTransientRetriedGitFailure } from '../infrastructure/adapters/GitTransientFailure.ts';
import GitWriteAttemptJournalAdapter from '../infrastructure/adapters/GitWriteAttemptJournalAdapter.ts';
import GitWritePublicationHistoryAdapter from '../infrastructure/adapters/GitWritePublicationHistoryAdapter.ts';
import ObservationCustodyCborCodec from '../infrastructure/adapters/ObservationCustodyCborCodec.ts';
import type CryptoPort from '../ports/CryptoPort.ts';
import type LoggerPort from '../ports/LoggerPort.ts';
import type PackMaintenancePort from '../ports/PackMaintenancePort.ts';
import type WarpAccessPort from '../ports/WarpAccessPort.ts';
import GitStorage from './GitStorage.ts';
import GuardedLogger from './GuardedLogger.ts';
import type SelectionDirectoryLayout from '../domain/retained/SelectionDirectoryLayout.ts';
import WarpCompositionOverrides from './WarpCompositionOverrides.ts';
import { gitStorageLocation } from './GitStorageLocation.ts';
import { getDefaultRuntimeHostNodePorts, type RuntimeHostNodePorts } from './RuntimeHostNodeDefaults.ts';
import type WarpAddress from './WarpAddress.ts';
import { resolveConeWrites, resolveWarpStorage, type WarpConeWriteStorage } from './WarpStorageRegistry.ts';

/**
 * Every graph's retention capacity, fixed the first time custody opens it. A slot is
 * spent for the graph's life by each attempt not cancelled, and git-cas cannot raise
 * a limit, so a lower value would eventually stop a busy graph accepting writes. Exhaustion
 * still has a typed receipt, but it is not a state an ordinary graph should reach.
 */
export const WARP_RETENTION_SLOTS = Number.MAX_SAFE_INTEGER;

/**
 * The most writers a graph admits: a new writer ID is refused once the basis frontier holds
 * this many (#1075). Writers already in the frontier keep writing past it (#1197).
 */
export const WARP_WRITER_LIMIT = 4096;

/**
 * Support limits. Lowering one strands Coordinates that crossed it, so treat them as raise-only.
 * A write retains its frontier's heads through shared frontier anchors, so what one write adds
 * does not grow with the writer count (#1197). `frontierBytes` bounds the stored frontier, and
 * so the writers one basis can name: about 36,800 to 72,300 with SHA-1 object IDs and about
 * 30,400 to 51,100 with SHA-256, as writer IDs run from 64 to 9 characters. ConeWriteLowering checks
 * writer admission first. A writer ID absent from an over-limit frontier gets
 * `writer-limit-reached`. A writer ID already there gets `retention-refused-frontier-limit`
 * if the encoded frontier exceeds `frontierBytes`.
 */
export const WARP_SUPPORT_LIMITS = new ObservationSupportLimits({
  dependencies: 4096, frontierBytes: 4 * 1024 * 1024, work: 1_000_000,
});

/** What a Warp drives. */
export type WarpWrites = {
  readonly executor: ConeWriteExecutor;
  readonly reads: ConeReadExecutor;
  readonly replicaIsolation: boolean;
  strandReads(strandId: string): ConeReadExecutor;
  /**
   * Opens the write path if no granted operation has yet, which marks the substrate, installs
   * the retention policy and sweeps unfinished attempts, then returns its custody.
   */
  openCustody(): Promise<ObservationCustodyService>;
  mintId(prefix?: string): string;
  stage(writer: string, staged: { readonly content: string; readonly metadata: ContentMetadataInput | undefined }): Promise<StagedContent>;
  closeStreams(): Promise<void>;
  close(): Promise<void>;
};

type WriterHosts = (writer: string) => Promise<RuntimeHostProduct>;

type OpenedPath = { readonly custody: ObservationCustodyService; readonly path: ConeWritePath };

/** A lane's cone basis, and the release of the storage services opened to read it. */
type OpenedCone = { readonly basis: ConeLaneBasis; strand(strandId: string): ConeLaneBasis; readonly descriptors: StrandStorePort; release(): Promise<void> };

/**
 * Composes one graph's write path over one opened Git repository. Composing changes nothing
 * in it: the cone, custody, the retention policy and the sweep wait for the first granted
 * write or reconcile, and a writer's host for its first granted write or stage (#1078).
 */
export async function composeWarpWrites(opening: {
  readonly address: WarpAddress;
  readonly access: WarpAccessPort;
  readonly logger: LoggerPort | undefined;
  readonly retention?: WriteOutcomeRetention;
  readonly replicaIsolation?: boolean;
}): Promise<WarpWrites> {
  const { address, access, retention } = opening;
  const replicaIsolation = opening.replicaIsolation ?? false;
  const overrides = WarpCompositionOverrides.for(access);
  const logger = opening.logger === undefined ? undefined : new GuardedLogger(opening.logger);
  const cwd = gitStorageLocation(address.storage);
  return composeOverStorage({ address, access, overrides, logger, retention, replicaIsolation, cwd, storage: await GitStorage.open({ cwd }) });
}

type WarpStorageComposition = {
  readonly address: WarpAddress;
  readonly access: WarpAccessPort;
  readonly overrides: WarpCompositionOverrides;
  readonly logger: LoggerPort | undefined;
  readonly retention: WriteOutcomeRetention | undefined;
  readonly replicaIsolation: boolean;
  readonly cwd: string;
  readonly storage: GitStorage;
};

function composeOverStorage(run: WarpStorageComposition): WarpWrites {
  const { address, access, overrides, logger, retention: outcomeRetention, replicaIsolation, cwd, storage } = run;
  const graph = address.name;
  const ports = getDefaultRuntimeHostNodePorts();
  const random = overrides.random ?? ports.random;
  const ids = new NodeIdMint(random);
  const git = resolveConeWrites(storage);
  const replicaIdentity = replicaIsolation ? new GitReplicaIdentityAdapter({ plumbing: git.history.plumbing, cwd, history: git.history, random }) : undefined;
  const hosts = writerHosts({ graph, storage, ports, logger });
  const content = new ContentStagingAuthority();
  const openCustody = onFirstUse(async () => await openCustodyService({ graph, git, ports, overrides }));
  const opened = onFirstUse(async () => await openPath({ graph, git, ports, overrides, storage, content, hosts, logger, retention: outcomeRetention, openCustody }));
  const streams = new ObservedContentStreams(new GitCasAssetStorageAdapter({ cas: git }), access, logger);
  const readCone = onFirstUse(async () => await openCone({ graph, git, ports, storage, directory: overrides.selectionDirectory }));
  const retention = new RetainedConeRead({ open: openCustody, crypto: ports.crypto, record: new RetainedReadingCodec(ports.codec), logger });
  const maintenance = new GitGeometricRepackAdapter({ plumbing: git.history.plumbing, packs: git.packs, logger });
  const executor = new ConeWriteExecutor({ graph, access, maintenance, path: async () => (await opened()).path, ...(replicaIdentity === undefined ? {} : { replicaIdentity }), ...(logger === undefined ? {} : { logger }) });
  return {
    openCustody: async () => (await opened()).custody,
    replicaIsolation,
    executor,
    ...composeReaders({ graph, git, crypto: ports.crypto, readCone, access, streams, logger, retention }),
    mintId: (prefix?: string) => ids.mint(prefix),
    stage: composeStage({ graph, content, hosts, replicaIdentity }),
    closeStreams: async () => await streams.close(),
    close: async () => await closeAfterMaintenance(maintenance, storage),
  };
}

/** Storage closes only once no repack still runs in it, so a process that saves once and closes is maintained too (#1041). */
async function closeAfterMaintenance(maintenance: PackMaintenancePort, storage: GitStorage): Promise<void> {
  await maintenance.settled();
  await storage.close();
}

function composeStage(fields: {
  readonly graph: string;
  readonly content: ContentStagingAuthority;
  readonly hosts: WriterHosts;
  readonly replicaIdentity: GitReplicaIdentityAdapter | undefined;
}): WarpWrites['stage'] {
  const { graph, content, hosts, replicaIdentity } = fields;
  return async (actor, staged) => {
    const writer = replicaIdentity === undefined
      ? actor
      : (await replicaIdentity.resolveForWrite({ graph, actor, fenceDivergence: false })).writer;
    return await content.stage({ assetStorage: (await hosts(writer))._assetStorage, content: staged.content, metadata: staged.metadata, slug: `${graph}/${writer}` });
  };
}

function composeReaders(fields: {
  retention: RetainedConeRead;
  graph: string; git: WarpConeWriteStorage; crypto: CryptoPort; readCone: () => Promise<OpenedCone>;
  access: WarpAccessPort; streams: ObservedContentStreams; logger: LoggerPort | undefined;
}): Pick<WarpWrites, 'reads' | 'strandReads'> {
  const { graph, git, crypto, readCone, access, streams, logger } = fields;
  const createId: CreateOpaqueId = (namespace, parts) => createOpaqueId(crypto, namespace, parts);
  const sharedRead = {
    retention: fields.retention,
    graph, access,
    createId,
    openContent: streams.open.bind(streams),
    ...(logger === undefined ? {} : { logger }),
  };
  return {
    reads: new ConeReadExecutor({
      ...sharedRead, cone: async () => (await readCone()).basis,
      captureTraversal: async () => await captureTraversal(graph, git.history, crypto),
    }),
    strandReads: strandId => new ConeReadExecutor({
      ...sharedRead, strandId, cone: async () => (await readCone()).strand(strandId),
      captureTraversal: async () => await captureGitStrandTraversal({
        graph, strandId, crypto, history: git.history, openCone: readCone,
      }),
    }),
  };
}

async function captureTraversal(graph: string, history: WarpConeWriteStorage['history'], crypto: CryptoPort): Promise<CapturedConeBasis> {
  // Capture the seed first so a later publication cannot select the seed for these older tips.
  const seedRevision = await history.readRef(ConeBasisHead.forLane(graph).ref());
  const tips = await GitConePatchFeedAdapter.writerTips(history, graph);
  return await CapturedConeBasis.of(crypto, graph, { seedRevision, tips });
}

/** Runs `open` once it succeeds; a failed open is tried again by the next caller. */
function onFirstUse<T>(open: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return async () => {
    const run = pending ?? open();
    pending = run;
    try {
      return await run;
    } catch (error) {
      pending = null;
      throw error;
    }
  };
}

/** Opens the cone and custody, which marks the substrate and installs or verifies the retention policy, then sweeps what earlier processes left. */
async function openPath(fields: {
  readonly openCustody: () => Promise<ObservationCustodyService>;
  readonly graph: string;
  readonly git: WarpConeWriteStorage;
  readonly ports: RuntimeHostNodePorts;
  readonly overrides: WarpCompositionOverrides;
  readonly storage: GitStorage;
  readonly content: ContentStagingAuthority;
  readonly hosts: WriterHosts;
  readonly logger: LoggerPort | undefined;
  readonly retention: WriteOutcomeRetention | undefined;
}): Promise<OpenedPath> {
  const { graph, git, ports, overrides, storage, content, hosts, logger, retention } = fields;
  const cone = await openCone({ graph, git, ports, storage, directory: overrides.selectionDirectory });
  const heard = logger === undefined ? {} : { logger };
  const lowering = new ConeWriteLowering({ graph, cone: cone.basis, content, crypto: ports.crypto, writers: new WriterFrontierLimit(overrides.writers ?? WARP_WRITER_LIMIT), openPatch: async (writer) => await (await hosts(writer)).createPatch(), transientHostFailure: isTransientRetriedGitFailure, ...heard });
  const custody = await custodyOrRelease(cone, fields.openCustody);
  const journal = createAttemptJournal({ graph, git, ports, retention });
  const probe = new WritePublicationProbe({ graph, history: new GitWritePublicationHistoryAdapter(git.history), messages: ports.commitMessageCodec });
  const settlement = new ConeWriteSettlement({ graph, custody, journal, ...heard });
  const clock = overrides.clock ?? (() => Date.now());
  const recovery = new ConeWriteRecovery({ graph, custody, journal, probe, settlement, clock, sweepLimit: overrides.sweepPage, ...heard });
  const publisher = new ConeWritePublisher({ graph, custody, journal, probe, settlement, clock, attempts: overrides.attempts ?? new EntropyObservationAttemptSource() });
  await recovery.sweep();
  return { custody, path: new ConeWritePath({ lowering, publisher, recovery }) };
}

function createAttemptJournal(fields: {
  readonly graph: string;
  readonly git: WarpConeWriteStorage;
  readonly ports: RuntimeHostNodePorts;
  readonly retention: WriteOutcomeRetention | undefined;
}): GitWriteAttemptJournalAdapter {
  const { graph, git, ports, retention } = fields;
  return new GitWriteAttemptJournalAdapter({
    graph, history: git.history, codec: ports.codec, custodyCodec: new ObservationCustodyCborCodec(ports.codec),
    ...(retention === undefined ? {} : { retention }),
  });
}

function writerHosts(fields: {
  readonly graph: string;
  readonly storage: GitStorage;
  readonly ports: RuntimeHostNodePorts;
  readonly logger: LoggerPort | undefined;
}): WriterHosts {
  const { graph, storage, ports, logger } = fields;
  const binding = resolveWarpStorage(storage);
  const opened = new Map<string, Promise<RuntimeHostProduct>>();
  return async (writer) => {
    const known = opened.get(writer) ?? openRuntimeHostProduct({
      persistence: binding.history, runtimeStorage: binding.runtimeStorage, graphName: graph, writerId: writer,
      codec: ports.codec, crypto: ports.crypto, random: ports.random, clock: ports.clock, trustCrypto: ports.trustCrypto, commitMessageCodec: ports.commitMessageCodec,
      httpClient: ports.httpClient, operationPolicy: ports.operationPolicy,
      ...(logger === undefined ? {} : { logger }),
    });
    opened.set(writer, known);
    try {
      return await known;
    } catch (error) {
      opened.delete(writer);
      throw error;
    }
  };
}

async function openCone(fields: {
  readonly graph: string;
  readonly directory: SelectionDirectoryLayout;
  readonly git: WarpConeWriteStorage;
  readonly ports: RuntimeHostNodePorts;
  readonly storage: GitStorage;
}): Promise<OpenedCone> {
  const { graph, git, ports, storage, directory } = fields;
  const services = await resolveWarpStorage(storage).runtimeStorage.createRuntimeStorageServices({
    timelineName: graph, codec: ports.codec, crypto: ports.crypto, commitMessageCodec: ports.commitMessageCodec,
  });
  const store = new GitConeRecordStoreAdapter({ history: git.history, codec: ports.codec, random: ports.random, directory });
  const feed = new GitConePatchFeedAdapter({ history: git.history, journal: services.patchJournal, commitMessageCodec: ports.commitMessageCodec });
  // The writer hosts of this composition take the production policy too; no option sets another one.
  const admission = ReferenceAdmissionPolicy.CURRENT;
  return {
    basis: ConeLaneBasis.ofLane({ lane: graph, directory, store, feed, admission }),
    strand: strandId => openGitStrandReadBasis({ graph, strandId, history: git.history, descriptors: services.strands, store, feed, directory, admission }),
    descriptors: services.strands,
    release: async () => await services.materializations.close(),
  };
}

/**
 * Custody for an opened cone. If custody does not open, the path-open fails and the next granted
 * operation opens the cone again, so this one's storage services are released now: otherwise each
 * failed open would keep one more set until the Warp closes.
 */
async function custodyOrRelease(cone: OpenedCone, open: () => Promise<ObservationCustodyService>): Promise<ObservationCustodyService> {
  try {
    return await open();
  } catch (error) {
    // These services took no workspace or lease, so their close has nothing to fail on.
    await cone.release();
    throw error;
  }
}

async function openCustodyService(fields: {
  readonly graph: string;
  readonly git: WarpConeWriteStorage;
  readonly ports: RuntimeHostNodePorts;
  readonly overrides: WarpCompositionOverrides;
}): Promise<ObservationCustodyService> {
  const { graph, git, ports, overrides } = fields;
  const custody = await GitCasObservationCustodyAdapter.open({
    reservations: git.reservations, graphName: graph, limit: overrides.limit ?? WARP_RETENTION_SLOTS, crypto: ports.crypto,
  });
  if (!(custody instanceof GitCasObservationCustodyAdapter)) {
    throw new RetentionStoreOpenError(custody);
  }
  return new ObservationCustodyService({
    custody: overrides.wrapCustody === undefined ? custody : overrides.wrapCustody(custody),
    support: new GitCasObservationSupportAdapter({
      publications: git.publications, assets: git.assets, history: git.history, crypto: ports.crypto,
      random: ports.random, codec: ports.codec, graphName: graph, limits: WARP_SUPPORT_LIMITS,
    }),
    codec: new ObservationCustodyCborCodec(ports.codec),
    crypto: ports.crypto,
    attempts: new EntropyObservationAttemptSource(),
  });
}
