import { isCurrentCheckpointSchema } from '../state/checkpointHelpers.ts';
import type {
  MaterializeLiveOptions,
  MaterializeStrategyRuntime,
} from './MaterializeStrategyRuntime.ts';
import type { MaterializeResult } from './MaterializeController.ts';
import ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';
import MaterializationCoordinate from '../../materialization/MaterializationCoordinate.ts';
import LiveMaterializationResolution from '../../materialization/LiveMaterializationResolution.ts';
import WarpError from '../../errors/WarpError.ts';
import type { MaterializationAcquisition } from '../../../ports/MaterializationStorePort.ts';
import type {
  CheckpointData,
  PatchWithSha,
} from '../../capabilities/PatchCollector.ts';
import type WarpStateCachePort from '../../../ports/WarpStateCachePort.ts';
import type { MaterializationEdgeTarget } from '../../../ports/MaterializationReadPort.ts';
import type { PropValue } from '../../types/PropValue.ts';
import type {
  WarpStateCoordinate,
} from '../../../ports/WarpStateCachePort.ts';
import {
  canUseSnapshot,
  snapshotToMaterializeResult,
} from './MaterializeSnapshotCacheResult.ts';
import { snapshotPublicationForReceipts } from './MaterializeSnapshotPublication.ts';
import { releaseAcquisitionAfterFailure } from './MaterializationWorkspaceCleanup.ts';
import RetainedMaterializationResumeStrategy from './RetainedMaterializationResumeStrategy.ts';
import { isNonEmptyPatchSha } from './MaterializeHelpers.ts';
import { resolveBoundedLiveMaterialization } from './BoundedLiveMaterialization.ts';
import { materializedResolution } from './MaterializedLiveResolution.ts';
import {
  readMaterializedEdgeProperties,
  readMaterializedNodePresence,
  readMaterializedNodeProperties,
} from './MaterializedLiveRead.ts';

export default class MaterializeLiveStrategy {
  private readonly runtime: MaterializeStrategyRuntime;
  private readonly retainedResume: RetainedMaterializationResumeStrategy;

  constructor(runtime: MaterializeStrategyRuntime) {
    this.runtime = runtime;
    this.retainedResume = new RetainedMaterializationResumeStrategy(runtime);
  }

  async materialize(opts: MaterializeLiveOptions): Promise<MaterializeResult> {
    const frontier = await this.runtime.deps.patches.getFrontier();
    if (frontier.size === 0) {
      return await this.runtime.emptyResult(null, frontier, snapshotPublicationForLiveOptions(opts));
    }
    const coordinate = this.snapshotCoordinate(frontier);
    const retainedResolved = await this.retainedResume.tryResume(coordinate, opts);
    if (retainedResolved !== null) {
      return retainedResolved;
    }
    const stateCache = this.runtime.deps.getStateCache?.() ?? null;
    return await this.resolveConfiguredStateCache(stateCache, coordinate, opts);
  }

  async resolveMaterialization(): Promise<LiveMaterializationResolution> {
    const frontier = await this.runtime.deps.patches.getFrontier();
    if (frontier.size === 0) {
      return emptyResolution();
    }

    const coordinate = this.snapshotCoordinate(frontier);
    const materializationCoordinate = new MaterializationCoordinate(coordinate);
    const retained = await this.runtime.deps.materializations.acquireExact(materializationCoordinate);
    if (retained !== null) {
      return await this.resolveRetainedMaterialization(retained, materializationCoordinate);
    }
    return await this.materializeAndAcquire(coordinate, materializationCoordinate);
  }

  async readNodePresence(nodeId: string): Promise<boolean | null> {
    const reader = this.runtime.deps.materializationRead;
    if (reader === undefined) {
      return null;
    }
    const resolution = await this.resolveMaterialization();
    let presence: boolean | null;
    try {
      presence = await readMaterializedNodePresence({
        materialization: resolution.materialization,
        nodeId,
        reader,
      });
    } catch (raw) {
      await releaseAcquisitionAfterFailure(resolution, this.runtime.deps.logger);
      throw raw;
    }
    await resolution.release();
    return presence;
  }

  async readNodeProperties(
    nodeId: string,
  ): Promise<Readonly<Record<string, PropValue>> | null | undefined> {
    const reader = this.runtime.deps.materializationRead;
    if (reader === undefined) {
      return undefined;
    }
    const resolution = await this.resolveMaterialization();
    let properties: Readonly<Record<string, PropValue>> | null | undefined;
    try {
      properties = await readMaterializedNodeProperties({
        materialization: resolution.materialization,
        nodeId,
        patches: this.runtime.deps.patches,
        reader,
      });
    } catch (raw) {
      await releaseAcquisitionAfterFailure(resolution, this.runtime.deps.logger);
      throw raw;
    }
    await resolution.release();
    return properties;
  }

  async readEdgeProperties(
    edge: MaterializationEdgeTarget,
  ): Promise<Readonly<Record<string, PropValue>> | null | undefined> {
    const reader = this.runtime.deps.materializationRead;
    if (reader === undefined) {
      return undefined;
    }
    const resolution = await this.resolveMaterialization();
    let properties: Readonly<Record<string, PropValue>> | null | undefined;
    try {
      properties = await readMaterializedEdgeProperties({
        edge,
        materialization: resolution.materialization,
        patches: this.runtime.deps.patches,
        reader,
      });
    } catch (raw) {
      await releaseAcquisitionAfterFailure(resolution, this.runtime.deps.logger);
      throw raw;
    }
    await resolution.release();
    return properties;
  }

  /** Refuses a root whose history this host refuses: another host with an open policy may have retained it (#1657). */
  private requireAdmittedRoot(retained: MaterializationAcquisition): void {
    const { materialization } = retained;
    ReferenceAdmissionPolicy.orClosed(this.runtime.deps.admission)
      .requireStoredBasis(materialization, `retained materialization ${materialization.bundle.toString()}`);
  }

  private async resolveRetainedMaterialization(
    retained: MaterializationAcquisition,
    coordinate: MaterializationCoordinate,
  ): Promise<LiveMaterializationResolution> {
    try {
      this.requireAdmittedRoot(retained);
      return retainedResolution(retained, coordinate);
    } catch (raw) {
      await releaseAcquisitionAfterFailure(retained, this.runtime.deps.logger);
      throw raw;
    }
  }

  private async materializeAndAcquire(
    coordinate: WarpStateCoordinate,
    materializationCoordinate: MaterializationCoordinate,
  ): Promise<LiveMaterializationResolution> {
    const bounded = await resolveBoundedLiveMaterialization({
      deps: this.runtime.deps,
      coordinate: materializationCoordinate,
    });
    if (bounded !== null) {
      return bounded;
    }
    const result = await this.replayCurrentCoordinate(coordinate, {
      receipts: false,
      wantDiff: false,
      publishSnapshot: false,
    });
    const acquired = await this.runtime.deps.materializations.acquireExact(materializationCoordinate);
    if (acquired === null) {
      throw resolutionError('newly retained handle could not be acquired');
    }
    try {
      return materializedResolution(result, acquired);
    } catch (raw) {
      await releaseAcquisitionAfterFailure(acquired, this.runtime.deps.logger);
      throw raw;
    }
  }

  private async resolveConfiguredStateCache(
    stateCache: WarpStateCachePort | null,
    coordinate: WarpStateCoordinate,
    opts: MaterializeLiveOptions,
  ): Promise<MaterializeResult> {
    if (stateCache !== null) {
      const resolved = await this.tryResolveSnapshotCache(stateCache, {
        coordinate,
        receipts: opts.receipts,
        wantDiff: opts.wantDiff,
      });
      if (resolved !== null) {
        return resolved;
      }
    }
    return await this.replayCurrentCoordinate(coordinate, opts);
  }

  private async replayCurrentCoordinate(
    coordinate: WarpStateCoordinate,
    opts: MaterializeLiveOptions,
  ): Promise<MaterializeResult> {
    const checkpoint = await this.runtime.deps.patches.loadCheckpoint();
    if (
      this.isCurrentCheckpoint(checkpoint)
      && await this.checkpointSupportsCoordinate(checkpoint, coordinate)
    ) {
      return await this.fromCheckpoint(checkpoint, opts, coordinate.frontier);
    }
    return await this.fromFrontier(coordinate, opts);
  }

  private isCurrentCheckpoint(
    checkpoint: CheckpointData | null | undefined,
  ): checkpoint is CheckpointData {
    return checkpoint !== null && checkpoint !== undefined && isCurrentCheckpointSchema(checkpoint.schema);
  }

  private async checkpointSupportsCoordinate(
    checkpoint: CheckpointData,
    coordinate: WarpStateCoordinate,
  ): Promise<boolean> {
    for (const [writerId, checkpointTip] of checkpoint.frontier) {
      if (!await this.checkpointWriterTipIsCompatible(
        checkpointTip,
        coordinate.frontier.get(writerId),
      )) {
        return false;
      }
    }
    return true;
  }

  private async checkpointWriterTipIsCompatible(
    checkpointTip: string,
    targetTip: string | undefined,
  ): Promise<boolean> {
    if (!isNonEmptyPatchSha(checkpointTip) || !isNonEmptyPatchSha(targetTip)) {
      return false;
    }
    return checkpointTip === targetTip || await this.checkpointTipPrecedesTarget(checkpointTip, targetTip);
  }

  private async checkpointTipPrecedesTarget(
    checkpointTip: string,
    targetTip: string,
  ): Promise<boolean> {
    const { patches } = this.runtime.deps;
    if (typeof patches.isAncestor !== 'function') {
      return false;
    }
    return await patches.isAncestor(checkpointTip, targetTip);
  }

  private async fromCheckpoint(
    checkpoint: CheckpointData,
    opts: MaterializeLiveOptions,
    frontier: Map<string, string> | null,
  ): Promise<MaterializeResult> {
    const provenanceBase = checkpoint.provenanceIndex;
    const reduction = await this.runtime.reducePatchStream(
      this.streamPatchesSinceCheckpoint(checkpoint, frontier),
      checkpoint.state,
      opts,
      this.snapshotCoordinate(frontier ?? checkpoint.frontier),
      provenanceBase,
    );
    return await this.runtime.buildResult({
      reduced: reduction.reduced,
      summary: reduction.summary,
      degraded: provenanceBase === undefined,
      ceiling: null,
      frontier,
      ...(opts.publishSnapshot === undefined
        ? {}
        : { publishSnapshot: opts.publishSnapshot }),
    });
  }

  private async *streamPatchesSinceCheckpoint(
    checkpoint: CheckpointData,
    frontier: Map<string, string> | null,
  ): AsyncIterable<PatchWithSha> {
    if (frontier !== null) {
      yield* this.runtime.deps.patches.streamForFrontierSinceCoordinate(
        frontier,
        null,
        this.checkpointCoordinate(checkpoint),
      );
      return;
    }
    yield* this.streamPatchesSince(checkpoint);
  }

  private checkpointCoordinate(checkpoint: CheckpointData): WarpStateCoordinate {
    return {
      frontier: checkpoint.frontier,
      ceiling: null,
    };
  }

  private async *streamPatchesSince(checkpoint: CheckpointData): AsyncIterable<PatchWithSha> {
    if (typeof this.runtime.deps.patches.streamPatchesSince === 'function') {
      yield* this.runtime.deps.patches.streamPatchesSince(checkpoint);
      return;
    }
    for (const entry of await this.runtime.deps.patches.loadPatchesSince(checkpoint)) {
      yield entry;
    }
  }

  private async fromFrontier(
    coordinate: WarpStateCoordinate,
    opts: MaterializeLiveOptions,
  ): Promise<MaterializeResult> {
    const reduction = await this.runtime.reducePatchStream(
      this.runtime.deps.patches.streamForFrontier(coordinate.frontier, coordinate.ceiling),
      undefined,
      opts,
      coordinate,
    );
    if (reduction.summary.patchCount === 0) {
      await reduction.reduced.workspace?.release();
      return await this.runtime.emptyResult(
        coordinate.ceiling,
        coordinate.frontier,
        snapshotPublicationForLiveOptions(opts),
      );
    }
    return await this.runtime.buildResult({
      reduced: reduction.reduced,
      summary: reduction.summary,
      degraded: false,
      ceiling: coordinate.ceiling,
      frontier: coordinate.frontier,
      ...(opts.publishSnapshot === undefined
        ? {}
        : { publishSnapshot: opts.publishSnapshot }),
    });
  }

  private snapshotCoordinate(frontier: Map<string, string>): WarpStateCoordinate {
    return {
      frontier,
      ceiling: null,
    };
  }

  private async tryResolveSnapshotCache(
    stateCache: WarpStateCachePort,
    opts: { coordinate: WarpStateCoordinate; receipts: boolean; wantDiff: boolean },
  ): Promise<MaterializeResult | null> {
    if (opts.receipts) {
      return null;
    }
    const exactResult = await this.tryResolveExactSnapshot(stateCache, opts);
    if (exactResult !== null) {
      return exactResult;
    }
    if (opts.wantDiff) {
      return null;
    }
    return await this.tryResolvePredecessorSnapshot(stateCache, opts);
  }

  private async tryResolveExactSnapshot(
    stateCache: WarpStateCachePort,
    opts: { coordinate: WarpStateCoordinate; receipts: boolean; wantDiff: boolean },
  ): Promise<MaterializeResult | null> {
    const exact = await stateCache.getExact(opts.coordinate);
    if (canUseSnapshot(exact, { receipts: opts.receipts })) {
      return await this.runtime.resumeExactMaterialization(exact, {
        wantDiff: opts.wantDiff,
      }) ?? snapshotToMaterializeResult(exact, this.runtime.deps.admission);
    }
    return null;
  }

  private async tryResolvePredecessorSnapshot(
    stateCache: WarpStateCachePort,
    opts: { coordinate: WarpStateCoordinate; receipts: boolean },
  ): Promise<MaterializeResult | null> {
    const predecessor = await stateCache.getBestCompatiblePredecessor(opts.coordinate);
    if (!canUseSnapshot(predecessor, { receipts: opts.receipts })) {
      return null;
    }

    const reduction = await this.runtime.reducePatchStream(
      this.runtime.deps.patches.streamForFrontierSinceCoordinate(
        opts.coordinate.frontier,
        opts.coordinate.ceiling,
        predecessor.coordinate,
      ),
      predecessor.state,
      {
        receipts: false,
        wantDiff: false,
      },
      opts.coordinate,
    );
    return await this.runtime.buildResult({
      reduced: reduction.reduced,
      summary: reduction.summary,
      degraded: true,
      ceiling: opts.coordinate.ceiling,
      frontier: opts.coordinate.frontier,
    });
  }
}

function emptyResolution(): LiveMaterializationResolution {
  return new LiveMaterializationResolution({
    materialization: null,
    source: 'empty',
    replayedPatchCount: 0,
    release: () => Promise.resolve(),
  });
}

function retainedResolution(
  acquired: MaterializationAcquisition,
  coordinate: MaterializationCoordinate,
): LiveMaterializationResolution {
  const retained = acquired.materialization;
  if (!retained.coordinate.equals(coordinate)) {
    throw resolutionError('retained handle coordinate does not match the requested coordinate');
  }
  return new LiveMaterializationResolution({
    materialization: retained,
    source: 'retained',
    replayedPatchCount: 0,
    release: async () => await acquired.release(),
  });
}

function snapshotPublicationForLiveOptions(
  opts: MaterializeLiveOptions,
): ReturnType<typeof snapshotPublicationForReceipts> {
  return snapshotPublicationForReceipts({
    receipts: opts.receipts || opts.publishSnapshot === false,
  });
}

function resolutionError(message: string): WarpError {
  return new WarpError(
    `Materialization resolution ${message}`,
    'E_MATERIALIZATION_RESUME',
  );
}
