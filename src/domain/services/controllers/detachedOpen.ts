/**
 * Shared helper for opening detached read-only runtime clones.
 *
 * Used by QueryController and MaterializeController for snapshot
 * isolation. Will be replaced by DetachedGraphFactory once DI is wired.
 */
import type CodecPort from '../../../ports/CodecPort.ts';
import type CryptoPort from '../../../ports/CryptoPort.ts';
import type RandomPort from '../../../ports/RandomPort.ts';
import type ClockPort from '../../../ports/ClockPort.ts';
import type LoggerPort from '../../../ports/LoggerPort.ts';
import type { CorePersistence } from '../../types/WarpPersistence.ts';
import type { NormalizedTrustConfig } from '../../runtimeHelpers.ts';
import type GCPolicy from '../GCPolicy.ts';
import type ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';
import type { DetachedGraphInternalReadSurface } from '../../capabilities/DetachedGraphFactory.ts';
import type RuntimeStorageProviderPort from '../../../ports/RuntimeStorageProviderPort.ts';
import type CheckpointPolicy from '../../warp/CheckpointPolicy.ts';

export type DetachedOpenOptions = {
  persistence: CorePersistence;
  runtimeStorage: RuntimeStorageProviderPort;
  graphName: string;
  writerId: string;
  gcPolicy: GCPolicy;
  autoMaterialize: false;
  onDeleteWithData: 'reject' | 'cascade' | 'warn';
  crypto: CryptoPort;
  random: RandomPort;
  clock: ClockPort;
  codec: CodecPort;
  audit: false;
  /** The host's owned-reference admission policy: a detached graph admits what its host admits (#1643). */
  referenceAdmission: ReferenceAdmissionPolicy;
  checkpointPolicy?: CheckpointPolicy | null;
  logger?: LoggerPort;
  trust?: NormalizedTrustConfig;
};

export type DetachedGraphOpen = (options: DetachedOpenOptions) => Promise<DetachedGraphInternalReadSurface>;

export type DetachedOpenHost = {
  _persistence: CorePersistence;
  _runtimeStorage: RuntimeStorageProviderPort;
  _graphName: string;
  _writerId: string;
  _gcPolicy: GCPolicy;
  _checkpointPolicy: CheckpointPolicy | null;
  _logger: LoggerPort | null;
  _trustConfig: NormalizedTrustConfig;
  _onDeleteWithData: 'reject' | 'cascade' | 'warn';
  _crypto: CryptoPort;
  _random: RandomPort;
  _clock: ClockPort;
  _codec: CodecPort;
  _referenceAdmission: ReferenceAdmissionPolicy;
};

function coreOptions(graph: DetachedOpenHost): DetachedOpenOptions {
  return {
    persistence: graph._persistence,
    runtimeStorage: graph._runtimeStorage,
    graphName: graph._graphName,
    writerId: graph._writerId,
    gcPolicy: graph._gcPolicy,
    autoMaterialize: false,
    onDeleteWithData: graph._onDeleteWithData,
    crypto: graph._crypto,
    random: graph._random,
    clock: graph._clock,
    codec: graph._codec,
    audit: false,
    referenceAdmission: graph._referenceAdmission,
  };
}

function addReadPolicy(opts: DetachedOpenOptions, g: DetachedOpenHost): void {
  opts.checkpointPolicy = g._checkpointPolicy;
  if (g._logger) { opts.logger = g._logger; }
}

function addConfigPorts(opts: DetachedOpenOptions, g: DetachedOpenHost): void {
  if (g._trustConfig !== undefined && g._trustConfig !== null) { opts.trust = g._trustConfig; }
}

/** Opens a detached read-only clone for snapshot queries. */
export async function openDetachedGraph(
  graph: DetachedOpenHost,
  open: DetachedGraphOpen,
): Promise<DetachedGraphInternalReadSurface> {
  const opts = coreOptions(graph);
  addReadPolicy(opts, graph);
  addConfigPorts(opts, graph);
  return await open(opts);
}
