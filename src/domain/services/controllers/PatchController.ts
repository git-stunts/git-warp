/**
 * PatchController — state mutation, writer lifecycle, discovery, and CRDT join.
 *
 * Extracted from patch.methods.js. WarpRuntime delegates to this controller
 * via defineProperty loops on the prototype.
 *
 * Discovery helpers (lamport, chain loading, tick enumeration) live in
 * PatchDiscovery.ts and are composed here.
 *
 * @module domain/services/controllers/PatchController
 */

import { PatchBuilder } from '../PatchBuilder.ts';
import type AllocationFloorStorePort from '../../../ports/AllocationFloorStorePort.ts';
import type DotRepairStorePort from '../../../ports/DotRepairStorePort.ts';
import SharedDotRemovalGuard from '../SharedDotRemovalGuard.ts';
import openDotMint from '../openDotMint.ts';
import { joinStates, applyWithDiff, applyWithReceipt, type WarpState } from '../JoinReducer.ts';
import { buildWriterRef } from '../../utils/RefLayout.ts';
import { Writer } from '../../warp/Writer.ts';
import { resolveWriterId } from '../../utils/WriterId.ts';
import PatchError from '../../errors/PatchError.ts';
import QueryError from '../../errors/QueryError.ts';
import {
  PatchDiscovery,
  type PatchDiscoveryHost,
  type LamportResult,
  type PatchEntry,
  type DiscoverTicksResult,
} from './PatchDiscovery.ts';
import type AdjacencyMap from '../../capabilities/AdjacencyMap.ts';
import VersionVector from '../../crdt/VersionVector.ts';
import type ReferenceAdmissionPolicy from '../ReferenceAdmissionPolicy.ts';
import type Patch from '../../types/Patch.ts';
import type AssetStoragePort from '../../../ports/AssetStoragePort.ts';
import type CommitMessageCodecPort from '../../../ports/CommitMessageCodecPort.ts';
import type ConfigPort from '../../../ports/ConfigPort.ts';
import type RandomPort from '../../../ports/RandomPort.ts';
import MissingWriterConfigurationError from '../../errors/MissingWriterConfigurationError.ts';
import type { PatchDiff } from '../../types/PatchDiff.ts';
import type { TickReceipt } from '../../types/TickReceipt.ts';
import type { LogicalIndex } from '../index/logicalIndexHelpers.ts';
import type PropertyIndexReader from '../index/PropertyIndexReader.ts';
import type { PatchCommitResult } from '../../types/PatchCommitResult.ts';
import type { AuditReceiptService } from '../audit/AuditReceiptService.ts';
import type { MaterializedStateUpdateOptions } from '../../capabilities/MaterializedStateUpdate.ts';
import { E_NO_STATE_MSG, E_STALE_STATE_MSG } from './QueryStateMessages.ts';
import { graphFrontierCoordinateRef } from '../admission/GraphCoordinateRef.ts';

type DeletePolicy = 'reject' | 'cascade' | 'warn';
type MaterializedAdjacency = {
  outgoing: ReadonlyMap<string, readonly { neighborId: string; label: string }[]>;
  incoming: ReadonlyMap<string, readonly { neighborId: string; label: string }[]>;
};
type SetMaterializedState = (
  state: WarpState,
  optionsOrDiff: PatchDiff | MaterializedStateUpdateOptions,
) => Promise<{
  state: WarpState;
  stateHash: string;
  adjacency: MaterializedAdjacency;
}>;

/**
 * The host interface that PatchController depends on.
 *
 * Documents the exact host surface the controller accesses,
 * making the coupling explicit and enabling lightweight mock hosts
 * in unit tests.
 */
export interface PatchHost extends PatchDiscoveryHost {
  _allocationFloors: AllocationFloorStorePort | null;
  _dotRepairs: DotRepairStorePort | null;
  /** The host's owned-reference policy, for its writes and for the cached state that takes them (#1313, #1643). */
  readonly _referenceAdmission: ReferenceAdmissionPolicy;
  _writerId: string;
  _random: RandomPort;
  _versionVector: VersionVector;
  _cachedState: WarpState | null;
  _stateDirty: boolean;
  _maxObservedLamport: number;
  _patchInProgress: boolean;
  _patchesSinceCheckpoint: number;
  _onDeleteWithData: DeletePolicy;
  _assetStorage: AssetStoragePort | null | undefined;
  _commitMessageCodec: CommitMessageCodecPort;
  _provenanceIndex: {
    addPatch: (
      sha: string,
      reads: readonly string[] | undefined,
      writes: readonly string[] | undefined,
    ) => void;
  } | null | undefined;
  _cachedFrontier: Map<string, string> | null | undefined;
  _lastFrontier: Map<string, string> | null | undefined;
  _auditService: Pick<AuditReceiptService, 'commit'> | null | undefined;
  _auditSkipCount: number;
  _cachedViewHash: string | null;
  _materializedGraph: { state: WarpState; stateHash: string | null; adjacency: AdjacencyMap } | null;
  _logicalIndex: LogicalIndex | null;
  _propertyReader: PropertyIndexReader | null;
  _cachedIndexTree: Record<string, Uint8Array> | null;
  _setMaterializedState: SetMaterializedState;
  _buildAdjacency: (state: WarpState) => MaterializedAdjacency;
}

/** Asserts that `_persistence` implements ConfigPort; explicit writer ids do not need it. */
function assertConfigReadPersistence(
  host: PatchHost,
): asserts host is PatchHost & { _persistence: PatchHost['_persistence'] & Pick<ConfigPort, 'configGet'> } {
  const persistence = host._persistence;
  if (!('configGet' in persistence) || typeof persistence.configGet !== 'function') {
    throw new MissingWriterConfigurationError();
  }
}

function assertConfigWritePersistence(
  host: PatchHost,
): asserts host is PatchHost & { _persistence: PatchHost['_persistence'] & Pick<ConfigPort, 'configSet'> } {
  const persistence = host._persistence;
  if (!('configSet' in persistence) || typeof persistence.configSet !== 'function') {
    throw new MissingWriterConfigurationError();
  }
}

// ── JoinReceipt ───────────────────────────────────────────────────────────────

export type JoinReceipt = {
  nodesAdded: number;
  nodesRemoved: number;
  edgesAdded: number;
  edgesRemoved: number;
  propsChanged: number;
  frontierMerged: boolean;
};

// ── PatchController ───────────────────────────────────────────────────────────

/**
 * Handles state mutation, writer lifecycle, discovery, and CRDT join
 * on behalf of WarpRuntime.
 */
export default class PatchController {
  readonly _host: PatchHost;
  private readonly _discovery: PatchDiscovery;

  constructor(host: PatchHost) {
    this._host = host;
    this._discovery = new PatchDiscovery(host);
  }

  // ── Patch creation ──────────────────────────────────────────────────────────

  /** Creates a new PatchBuilder for this graph. */
  async createPatch(): Promise<PatchBuilder> {
    const h = this._host;

    const { lamport, parentSha } = await this._nextLamport();

    const opts: ConstructorParameters<typeof PatchBuilder>[0] = {
      persistence: h._persistence,
      graphName: h._graphName,
      writerId: h._writerId,
      lamport,
      versionVector: h._versionVector,
      dotMint: await openDotMint({
        writerId: h._writerId, commits: h._persistence, codec: h._commitMessageCodec, journal: h._patchJournal, headSha: parentSha, floors: h._allocationFloors,
      }),
      getCurrentState: () => h._cachedState,
      getSnapshotFrontier: () => h._cachedFrontier ?? null,
      removalGuard: await SharedDotRemovalGuard.load(h._dotRepairs, 'lane'),
      expectedParentSha: parentSha,
      onDeleteWithData: h._onDeleteWithData,
      onCommitSuccess: (commitOpts) => this._onPatchCommitted(h._writerId, commitOpts),
      commitMessageCodec: h._commitMessageCodec,
      referenceActivation: h._referenceAdmission.activation,
    };

    if (h._cachedFrontier !== null && h._cachedFrontier !== undefined) {
      opts.evaluationCoordinateRef = graphFrontierCoordinateRef(h._graphName, h._cachedFrontier);
    }

    if (h._patchJournal !== null && h._patchJournal !== undefined) {
      opts.patchJournal = h._patchJournal;
    }
    if (h._logger !== null && h._logger !== undefined) {
      opts.logger = h._logger;
    }
    if (h._assetStorage !== null && h._assetStorage !== undefined) {
      opts.assetStorage = h._assetStorage;
    }

    return new PatchBuilder(opts);
  }

  /** Convenience wrapper: creates a patch, runs the callback, and commits. */
  async patch(build: (p: PatchBuilder) => void | Promise<void>): Promise<string> {
    return (await this.patchWithEvidence(build)).sha;
  }

  /** Builds and publishes one patch while preserving storage evidence. */
  async patchWithEvidence(
    build: (p: PatchBuilder) => void | Promise<void>,
  ): Promise<PatchCommitResult> {
    const h = this._host;
    if (h._patchInProgress) {
      throw new PatchError(
        'graph.patch() is not reentrant. Use createPatch() for nested or concurrent patches.',
        { code: 'E_PATCH_REENTRANT' },
      );
    }
    h._patchInProgress = true;
    try {
      const p = await this.createPatch();
      await build(p);
      return await p.commitWithEvidence();
    } finally {
      h._patchInProgress = false;
    }
  }

  /** Applies multiple patches sequentially. */
  async patchMany(...builds: Array<(p: PatchBuilder) => void | Promise<void>>): Promise<string[]> {
    if (builds.length === 0) {
      return [];
    }
    const shas: string[] = [];
    for (const build of builds) {
      shas.push(await this.patch(build));
    }
    return shas;
  }

  // ── Lamport + chain loading (delegate to PatchDiscovery) ────────────────────

  /**
   * Gets the next lamport timestamp and current parent SHA for this writer.
   */
  async _nextLamport(): Promise<LamportResult> {
    const h = this._host;
    const writerRef = buildWriterRef(h._graphName, h._writerId);
    return await this._discovery.nextLamportFor(writerRef);
  }

  /**
   * Loads a patch chain starting from an explicit tip SHA.
   */
  async _loadPatchChainFromSha(tipSha: string, stopAtSha: string | null = null): Promise<PatchEntry[]> {
    return await this._discovery.loadPatchChainFromSha(tipSha, stopAtSha);
  }

  /**
   * Loads all patches from a writer's ref chain.
   */
  async _loadWriterPatches(writerId: string, stopAtSha: string | null = null): Promise<PatchEntry[]> {
    return await this._discovery.loadWriterPatches(writerId, stopAtSha);
  }

  /**
   * Returns patches from a writer's ref chain (public API).
   */
  async getWriterPatches(writerId: string, stopAtSha: string | null = null): Promise<PatchEntry[]> {
    return await this._discovery.loadWriterPatches(writerId, stopAtSha);
  }

  /**
   * Discovers all writers that have written to this graph.
   */
  async discoverWriters(): Promise<string[]> {
    return await this._discovery.discoverWriters();
  }

  /**
   * Discovers all distinct Lamport ticks across all writers.
   */
  async discoverTicks(): Promise<DiscoverTicksResult> {
    return await this._discovery.discoverTicks();
  }

  // ── Post-commit hook ────────────────────────────────────────────────────────

  /**
   * Post-commit hook: updates version vector, eager re-materialize,
   * provenance index, frontier, and audit service.
   *
   * The patch is already published when this runs. When the cached state cannot
   * take it, the state is marked stale, so the next read materializes the
   * history again and does not answer without the patch (#1643).
   */
  async _onPatchCommitted(
    writerId: string,
    { patch: committed, sha }: { patch?: Patch; sha?: string } = {},
  ): Promise<void> {
    const h = this._host;
    if (committed === undefined) {
      h._versionVector.increment(writerId);
    } else {
      h._versionVector = h._versionVector.merge(VersionVector.from(committed.context));
    }
    if (committed?.lamport !== undefined && committed.lamport > h._maxObservedLamport) {
      h._maxObservedLamport = committed.lamport;
    }
    h._patchesSinceCheckpoint++;
    if (h._cachedState && !h._stateDirty && committed && typeof sha === 'string' && sha.length > 0) {
      try {
        await this._advanceCachedState(writerId, { state: h._cachedState, patch: committed, sha });
      } catch (error) {
        this._markStateStale(sha);
        throw error;
      }
    } else {
      this._markStateStale(sha);
    }
  }

  /** Applies a published patch to the clean cached state and moves the host's records to it. */
  private async _advanceCachedState(
    writerId: string,
    { state, patch: committed, sha }: { state: WarpState; patch: Patch; sha: string },
  ): Promise<void> {
    const h = this._host;
    let tickReceipt: TickReceipt | null = null;
    let diff: PatchDiff | null = null;
    if (h._auditService) {
      const result = applyWithReceipt(state, committed, sha, h._referenceAdmission);
      tickReceipt = result.receipt;
    } else {
      const result = applyWithDiff(state, committed, sha, h._referenceAdmission);
      diff = result.diff;
    }
    const materializedFrontier = h._cachedFrontier === null || h._cachedFrontier === undefined
      ? null
      : new Map(h._cachedFrontier);
    materializedFrontier?.set(writerId, sha);
    await h._setMaterializedState(state, {
      diff,
      ...(materializedFrontier === null
        ? {}
        : { coordinate: { frontier: materializedFrontier, ceiling: null } }),
    });
    if (h._provenanceIndex) {
      h._provenanceIndex.addPatch(
        sha,
        committed.reads,
        committed.writes,
      );
    }
    if (h._lastFrontier) {
      h._lastFrontier.set(writerId, sha);
    }
    if (h._auditService && tickReceipt) {
      try {
        await h._auditService.commit(tickReceipt);
      } catch {
        // Data commit already succeeded. Logged inside service.
      }
    }
  }

  /** Marks the cached state as behind the published history; the audit of `sha` is skipped. */
  private _markStateStale(sha: string | undefined): void {
    const h = this._host;
    h._stateDirty = true;
    h._cachedViewHash = null;
    if (h._auditService) {
      h._auditSkipCount++;
      h._logger?.warn('[warp:audit]', {
        code: 'AUDIT_SKIPPED_DIRTY_STATE',
        sha,
        skipCount: h._auditSkipCount,
      });
    }
  }

  // ── Writer lifecycle ────────────────────────────────────────────────────────

  /** Creates a Writer bound to an existing (or resolved) writer ID. */
  async writer(writerId?: string): Promise<Writer> {
    const h = this._host;
    const configGet = async (key: string): Promise<string | null> => {
      assertConfigReadPersistence(h);
      return await h._persistence.configGet(key);
    };
    const configSet = async (key: string, value: string): Promise<void> => {
      assertConfigWritePersistence(h);
      await h._persistence.configSet(key, value);
    };

    const resolvedWriterId = await resolveWriterId({
      random: h._random, graphName: h._graphName, explicitWriterId: writerId, configGet, configSet,
    });
    return this._writerFor(resolvedWriterId);
  }

  /** A Writer for an already resolved writer id, including a derived `repair.<writer>` id (#1022). */
  _writerFor(resolvedWriterId: string): Writer {
    const h = this._host;
    const persistence = h._persistence;
    const patchJournal = h._patchJournal;
    if (patchJournal === null || patchJournal === undefined) {
      throw new PatchError('patchJournal is required for writer()', { code: 'E_MISSING_JOURNAL' });
    }
    const writerOpts: ConstructorParameters<typeof Writer>[0] = {
      persistence,
      graphName: h._graphName,
      writerId: resolvedWriterId,
      versionVector: h._versionVector,
      getCurrentState: () => h._cachedState,
      onDeleteWithData: h._onDeleteWithData,
      onCommitSuccess: (opts) => this._onPatchCommitted(resolvedWriterId, opts),
      patchJournal,
      allocationFloors: h._allocationFloors,
      dotRepairs: h._dotRepairs,
      commitMessageCodec: h._commitMessageCodec,
      referenceActivation: h._referenceAdmission.activation,
    };
    if (h._logger !== null && h._logger !== undefined) {
      writerOpts.logger = h._logger;
    }
    if (h._assetStorage !== null && h._assetStorage !== undefined) {
      writerOpts.assetStorage = h._assetStorage;
    }
    return new Writer(writerOpts);
  }

  // ── State helpers ───────────────────────────────────────────────────────────

  /**
   * Ensures cached state is fresh.
   */
  _ensureFreshState(): Promise<void> {
    const h = this._host;
    if (!h._cachedState) {
      return Promise.reject(new QueryError(E_NO_STATE_MSG, { code: QueryError.E_NO_STATE }));
    }
    if (h._stateDirty) {
      return Promise.reject(new QueryError(E_STALE_STATE_MSG, { code: QueryError.E_STALE_STATE }));
    }
    return Promise.resolve();
  }

  /** Reads a patch through the semantic journal locator. */
  async _readPatch(
    patchMeta: ReturnType<CommitMessageCodecPort['decodePatch']>,
  ): Promise<Patch> {
    const journal = this._host._patchJournal;
    if (journal === null || journal === undefined) {
      throw new PatchError('patchJournal is required for patch reads', { code: 'E_MISSING_JOURNAL' });
    }
    return await journal.readPatch(patchMeta);
  }

  // ── CRDT join ───────────────────────────────────────────────────────────────

  /**
   * Joins an external WarpState into the cached state using CRDT merge.
   */
  join(otherState: WarpState): { state: WarpState; receipt: JoinReceipt } {
    const h = this._host;
    if (!h._cachedState) {
      throw new QueryError(E_NO_STATE_MSG, { code: QueryError.E_NO_STATE });
    }

    if (
      otherState === null ||
      otherState === undefined ||
      !('nodeAlive' in otherState) ||
      !('edgeAlive' in otherState)
    ) {
      throw new QueryError('Invalid state: must be a valid WarpState object', { code: QueryError.E_INVALID_STATE });
    }

    // An outside state is a starting state too: the host decides on its owned references before the merge (#1651).
    h._referenceAdmission.requireState(otherState.references);

    const beforeNodes = h._cachedState.nodeAlive.elements().length;
    const beforeEdges = h._cachedState.edgeAlive.elements().length;
    const beforeFrontierSize = h._cachedState.observedFrontier.size;

    const mergedState = joinStates(h._cachedState, otherState);

    const afterNodes = mergedState.nodeAlive.elements().length;
    const afterEdges = mergedState.edgeAlive.elements().length;
    const afterFrontierSize = mergedState.observedFrontier.size;

    let propsChanged = 0;
    for (const entry of mergedState.nodeProperties()) {
      const oldReg = h._cachedState.getEncodedProp(entry.encodedKey);
      if (!oldReg || oldReg.cleared !== entry.register.cleared || oldReg.value !== entry.register.value) { propsChanged++; }
    }
    for (const entry of mergedState.edgeProperties()) {
      const oldReg = h._cachedState.getEncodedProp(entry.encodedKey);
      if (!oldReg || oldReg.cleared !== entry.register.cleared || oldReg.value !== entry.register.value) { propsChanged++; }
    }

    const receipt: JoinReceipt = {
      nodesAdded: Math.max(0, afterNodes - beforeNodes),
      nodesRemoved: Math.max(0, beforeNodes - afterNodes),
      edgesAdded: Math.max(0, afterEdges - beforeEdges),
      edgesRemoved: Math.max(0, beforeEdges - afterEdges),
      propsChanged,
      frontierMerged:
        afterFrontierSize !== beforeFrontierSize ||
        !this._frontierEquals(h._cachedState.observedFrontier, mergedState.observedFrontier),
    };

    h._cachedState = mergedState;
    h._versionVector = mergedState.observedFrontier.clone();

    const adjacency = h._buildAdjacency(mergedState);
    h._materializedGraph = { state: mergedState, stateHash: null, adjacency };

    h._logicalIndex = null;
    h._propertyReader = null;
    h._cachedViewHash = null;
    h._cachedIndexTree = null;
    h._stateDirty = false;

    return { state: mergedState, receipt };
  }

  /**
   * Compares two version vectors for equality.
   */
  _frontierEquals(a: VersionVector, b: VersionVector): boolean {
    return a.equals(b);
  }
}
