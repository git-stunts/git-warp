/** Fluent schema:2 patch builder. Add dots come from the chain's DotMint. */
import SharedDotRemovalGuard from './SharedDotRemovalGuard.ts';
import nullLogger from '../utils/nullLogger.ts';
import VersionVector from '../crdt/VersionVector.ts';
import type DotMint from '../crdt/DotMint.ts';
import Patch from '../types/Patch.ts';
import NodeAdd from '../types/ops/NodeAdd.ts';
import PropSet from '../types/ops/PropSet.ts';
import BoundedNodeRemovalBasis from './BoundedNodeRemovalBasis.ts';
import captureObservedWriteBasis, { readWriterHeadContext } from './captureObservedWriteBasis.ts';
import ConeWriteBasis from './cone/ConeWriteBasis.ts';
import type ConeBasis from './cone/ConeBasis.ts';
import type ConeWritePremise from './cone/ConeWritePremise.ts';
import ConeWriteRaces from './cone/ConeWriteRaces.ts';
import type ConeWriteTargets from './cone/ConeWriteTargets.ts';
import InWriteAddDots from './InWriteAddDots.ts';
import type ObservedWriteFrontier from '../types/ObservedWriteFrontier.ts';
import EdgeAdd from '../types/ops/EdgeAdd.ts';
import type { PatchOp } from '../types/ops/unions.ts';
import { encodeEdgeKey } from './KeyCodec.ts';
import { lowerCanonicalOp } from './OpNormalizer.ts';
import PatchError from '../errors/PatchError.ts';
import { canonicalStringify } from '../utils/canonicalStringify.ts';
import {
  assertNoReservedBytes,
  resolveEffectId,
} from './PatchBuilderValidation.ts';
import type { ContentInput, ContentMetadataInput } from './PatchBuilderContent.ts';
import { allocateEntityCapture, planEntityCapturePayload } from './PatchBuilderEntity.ts';
import PatchBuilderCanonicalNodeRuntime from './PatchBuilderCanonicalNodeRuntime.ts';
import PatchBuilderPropertyRuntime from './PatchBuilderPropertyRuntime.ts';
import PatchBuilderRemovalRuntime from './PatchBuilderRemovalRuntime.ts';
import PatchBuilderReferenceRuntime from './PatchBuilderReferenceRuntime.ts';
import type { PropValue } from '../types/PropValue.ts';
import type { UnsetMarker } from '../api/UnsetMarker.ts';
import OwnedReferenceActivation from '../graph/reference/OwnedReferenceActivation.ts';
import type GraphReference from '../graph/reference/GraphReference.ts';
import type { ReferenceOwner } from '../graph/reference/OwnershipFact.ts';
import type { EntityCapturePayload } from '../types/EntityCapturePayload.ts';
import EntityAdmissionBoundary from '../types/EntityAdmissionBoundary.ts';
import EntityAdmissionOrigin from '../types/EntityAdmissionOrigin.ts';
import { capturePatchBuilderCausalBasis, readPatchBuilderCausalBasis } from './admission/PatchBuilderCausalBasis.ts';
import { requireCommitMessageCodec } from './codec/CommitMessageCodecRequirement.ts';
import { commitPatch } from './PatchCommitter.ts';
import type { PatchCommitResult } from '../types/PatchCommitResult.ts';
import type { WarpState } from './JoinReducer.ts';
import type WarpKernelPort from '../../ports/WarpKernelPort.ts';
import type PatchJournalPort from '../../ports/PatchJournalPort.ts';
import type LoggerPort from '../../ports/LoggerPort.ts';
import type AssetStoragePort from '../../ports/AssetStoragePort.ts';
import type CommitMessageCodecPort from '../../ports/CommitMessageCodecPort.ts';
import type AssetHandle from '../storage/AssetHandle.ts';
import type ContentAttachmentPayload from '../graph/ContentAttachmentPayload.ts';
import type { ContentAttachmentEdgeWriteTarget } from '../graph/ContentAttachmentWriteIntent.ts';

type DeletePolicy = 'reject' | 'cascade' | 'warn';

type PatchBuilderOptions = {
  persistence: WarpKernelPort;
  graphName: string;
  writerId: string;
  lamport: number;
  versionVector: VersionVector;
  dotMint: DotMint;
  getCurrentState: () => WarpState | null;
  getSnapshotFrontier?: () => ReadonlyMap<string, string> | null;
  evaluationCoordinateRef?: string;
  admissionParticipantId?: string;
  expectedParentSha?: string | null;
  targetRefPath?: string;
  onCommitSuccess?: ((result: PatchCommitResult) => void | Promise<void>) | null;
  onDeleteWithData?: DeletePolicy;
  patchJournal?: PatchJournalPort;
  commitMessageCodec?: CommitMessageCodecPort;
  logger?: LoggerPort;
  assetStorage?: AssetStoragePort;
  removalGuard?: SharedDotRemovalGuard;
  /** The owned-reference gate of the host (#819, #1643); a closed gate when absent. */
  referenceActivation?: OwnedReferenceActivation;
};

export class PatchBuilder {
  private readonly _persistence: WarpKernelPort;
  private readonly _graphName: string;
  private readonly _writerId: string;
  private readonly _targetRefPath: string | null;
  private _lamport: number;
  private _removalBasis: BoundedNodeRemovalBasis | ConeWriteBasis | null = null;
  private readonly _removals: PatchBuilderRemovalRuntime;
  private _observedFrontier: ObservedWriteFrontier | undefined;
  private _vv: VersionVector;
  private readonly _dotMint: DotMint;
  private readonly _getCurrentState: () => WarpState | null;
  private _snapshotFrontier: ReadonlyMap<string, string> | undefined;
  private readonly _getSnapshotFrontier: (() => ReadonlyMap<string, string> | null) | undefined;
  private readonly _expectedParentSha: string | null;
  private readonly _onCommitSuccess: ((result: PatchCommitResult) => void | Promise<void>) | null;
  private readonly _onDeleteWithData: DeletePolicy;
  private readonly _patchJournal: PatchJournalPort | null;
  private readonly _commitMessageCodec: CommitMessageCodecPort | null;
  private readonly _logger: LoggerPort;
  private readonly _properties: PatchBuilderPropertyRuntime;
  private readonly _canonicalNodes: PatchBuilderCanonicalNodeRuntime;
  private readonly _references: PatchBuilderReferenceRuntime;
  private readonly _ops: PatchOp[] = [];
  private readonly _nodesAdded = new Set<string>();
  private readonly _nodesRemoved = new Set<string>();
  private readonly _edgesRemoved = new Set<string>();
  private readonly _edgesAdded = new Set<string>();
  private readonly _nodeAddDots = new InWriteAddDots();
  private readonly _edgeAddDots = new InWriteAddDots();
  private readonly _observedOperands = new Set<string>();
  private readonly _writes = new Set<string>();
  private readonly _entityAdmissions: EntityAdmissionBoundary[] = [];
  private _snapshotState: WarpState | null | undefined = undefined;
  private _committed = false;
  private _committing = false;

  constructor(options: PatchBuilderOptions) {
    this._persistence = options.persistence;
    this._graphName = options.graphName;
    this._writerId = options.writerId;
    this._targetRefPath = options.targetRefPath !== undefined && options.targetRefPath.length > 0 ? options.targetRefPath : null;
    this._lamport = options.lamport;
    this._dotMint = options.dotMint.requireWriter(options.writerId);
    this._vv = this._dotMint.observed(options.versionVector.clone());
    this._getCurrentState = options.getCurrentState;
    this._getSnapshotFrontier = options.getSnapshotFrontier;
    this._expectedParentSha = options.expectedParentSha ?? null;
    this._onCommitSuccess = options.onCommitSuccess ?? null;
    this._onDeleteWithData = options.onDeleteWithData ?? 'warn';
    this._patchJournal = options.patchJournal ?? null;
    this._commitMessageCodec = options.commitMessageCodec ?? null;
    this._logger = options.logger ?? nullLogger;
    this._properties = new PatchBuilderPropertyRuntime({
      assetStorage: options.assetStorage ?? null, assertMutable: () => this._assertNotCommitted(),
      edgesAdded: this._edgesAdded, edgesRemoved: this._edgesRemoved, nodesRemoved: this._nodesRemoved,
      getSnapshotState: () => this._getSnapshotState(), getWriteBasis: () => this._removalBasis,
      graphName: this._graphName, nodesAdded: this._nodesAdded, observedOperands: this._observedOperands,
      ops: this._ops, writes: this._writes,
    });
    this._canonicalNodes = new PatchBuilderCanonicalNodeRuntime({
      getSnapshotState: () => this._getSnapshotState(), getWriteBasis: () => this._removalBasis,
      ops: this._ops, nodesAdded: this._nodesAdded, nodesRemoved: this._nodesRemoved,
      observedOperands: this._observedOperands, writes: this._writes,
      addNode: (id) => { this.addNode(id); },
      setProperty: (id, key, value) => { this.setProperty(id, key, value); },
      clearProperty: (id, key) => { this.clearProperty(id, key); },
    });
    this._references = new PatchBuilderReferenceRuntime({
      graphName: this._graphName, activation: OwnedReferenceActivation.orClosed(options.referenceActivation),
      getSnapshotState: () => this._getSnapshotState(), getWriteBasis: () => this._removalBasis,
      addedInWrite: (element) => this._nodesAdded.has(element) || this._edgesAdded.has(element),
      removedInWrite: (element) => this._nodesRemoved.has(element) || this._edgesRemoved.has(element),
      inWriteDots: (element) => [...this._nodeAddDots.of(element), ...this._edgeAddDots.of(element)],
      mint: () => { const dot = this._dotMint.issue(); this._vv.include(dot); return dot; },
    });
    this._removals = new PatchBuilderRemovalRuntime({
      getSnapshotState: () => this._getSnapshotState(), getWriteBasis: () => this._removalBasis,
      deletePolicy: this._onDeleteWithData, logger: this._logger, removalGuard: options.removalGuard ?? SharedDotRemovalGuard.NONE,
      nodeAddDots: this._nodeAddDots, edgeAddDots: this._edgeAddDots, nodesRemoved: this._nodesRemoved,
      edgesRemoved: this._edgesRemoved, observedOperands: this._observedOperands, ops: this._ops,
      guardOwnership: (ops) => this._references.guardRemoval(ops),
    });
    capturePatchBuilderCausalBasis(this, {
      graphName: options.graphName, writerId: options.writerId, participantId: options.admissionParticipantId ?? options.writerId,
      expectedParentSha: this._expectedParentSha, evaluationCoordinateRef: options.evaluationCoordinateRef ?? null,
    });
  }

  // ── State access ───────────────────────────────────────────────────

  private _getSnapshotState(): WarpState | null {
    if (this._snapshotState === undefined) {
      this._snapshotState = this._getCurrentState() ?? null;
      const frontier = this._getSnapshotFrontier?.();
      this._snapshotFrontier = frontier === null || frontier === undefined ? undefined : new Map(frontier);
    }
    return this._snapshotState;
  }

  private _assertNotCommitted(): void {
    if (this._committed || this._committing) {
      throw new PatchError('PatchBuilder already committed — create a new builder', {
        code: 'E_PATCH_ALREADY_COMMITTED',
      });
    }
  }

  addNode(nodeId: string): PatchBuilder {
    this._assertNotCommitted();
    assertNoReservedBytes(nodeId, 'nodeId');
    const dot = this._dotMint.issue();
    this._vv.include(dot);
    this._ops.push(new NodeAdd(nodeId, dot));
    this._nodesAdded.add(nodeId);
    this._nodeAddDots.record(nodeId, dot);
    this._writes.add(nodeId);
    return this;
  }

  createNode(nodeId: string, props?: Readonly<Record<string, PropValue>>): PatchBuilder {
    this._assertNotCommitted(); this._canonicalNodes.createNode(nodeId, props); return this;
  }
  putNode(nodeId: string, props: Readonly<Record<string, PropValue>>): PatchBuilder {
    this._assertNotCommitted(); this._canonicalNodes.putNode(nodeId, props); return this;
  }
  patchNode(nodeId: string, props: Readonly<Record<string, PropValue | UnsetMarker>>): PatchBuilder {
    this._assertNotCommitted(); this._canonicalNodes.patchNode(nodeId, props); return this;
  }
  clearProperty(nodeId: string, key: string): PatchBuilder {
    this._assertNotCommitted(); this._properties.clearNodeProperty(nodeId, key); return this;
  }

  /** Creates one entity and its initial payload in a single-subject patch. */
  addEntity(nodeId: string, properties: EntityCapturePayload): PatchBuilder {
    return this.addRetainedEntity(nodeId, properties, EntityAdmissionOrigin.suppliedSubject());
  }

  /** Replays one trusted retained entity without discarding its birth origin. */
  addRetainedEntity(nodeId: string, properties: EntityCapturePayload, origin: EntityAdmissionOrigin): PatchBuilder {
    this._assertNotCommitted();
    if (!(origin instanceof EntityAdmissionOrigin)) {
      throw new PatchError('Retained entity requires an admission origin', { code: 'E_PATCH_ENTITY_ADMISSION_ORIGIN' });
    }
    const basis = this._removalBasis instanceof ConeWriteBasis ? this._removalBasis : null;
    const scope = { added: this._nodesAdded, state: this._getSnapshotState(), basis };
    const payload = planEntityCapturePayload(nodeId, properties, scope);
    const operationIndex = this._ops.length;
    this.addNode(nodeId);
    this._ops.push(...payload);
    this._entityAdmissions.push(new EntityAdmissionBoundary({ operationCount: 1 + payload.length, operationIndex, origin }));
    return this;
  }
  addEntityAuto(namespace: string, properties: EntityCapturePayload): PatchBuilder {
    this._assertNotCommitted();
    const capture = allocateEntityCapture({ namespace, properties, scope: { added: this._nodesAdded, state: this._getSnapshotState() }, mint: this._dotMint });
    this._vv.include(capture.dot);
    const operationIndex = this._ops.length;
    this._ops.push(new NodeAdd(capture.nodeId, capture.dot), ...capture.payload);
    this._nodesAdded.add(capture.nodeId);
    this._nodeAddDots.record(capture.nodeId, capture.dot);
    this._writes.add(capture.nodeId);
    this._entityAdmissions.push(new EntityAdmissionBoundary({ operationCount: 1 + capture.payload.length, operationIndex, origin: EntityAdmissionOrigin.allocated(namespace, capture.dot) }));
    return this;
  }
  /** Captures one bounded membership observation before any operations are lowered. */
  async prepareWriteBasis(nodeIds: readonly string[]): Promise<void> {
    this._assertNotCommitted();
    if (this._ops.length > 0) {throw new PatchError('Write callback supplied operations before intent lowering', { code: 'E_WRITE_INTENT_PUBLICATION' });}
    await this._prepareObservation(nodeIds);
    if (nodeIds.length === 0 || this._getSnapshotState() !== null) {return;}
    if (this._ops.length > 0 || this._targetRefPath !== null || this._patchJournal === null) {
      throw new PatchError('Bounded node removal requires a worldline journal before lowering', { code: 'E_PATCH_NO_STATE' });
    }
    nodeIds.forEach((nodeId) => assertNoReservedBytes(nodeId, 'nodeId'));
    const basis = await BoundedNodeRemovalBasis.capture({
      refs: this._persistence, journal: this._patchJournal, graphName: this._graphName,
      writerId: this._writerId, expectedParentSha: this._expectedParentSha, targets: new Set(nodeIds),
      observation: this._observedFrontier,
    });
    this._assertNotCommitted();
    if (this._ops.length > 0) {throw new PatchError('Write changed during basis capture', { code: 'E_PATCH_NO_STATE' });}
    this._removalBasis = basis;
    this._vv = this._dotMint.observed(this._vv.merge(basis.context()));
    this._lamport = Math.max(this._lamport, basis.lamport + 1);
    capturePatchBuilderCausalBasis(this, { ...readPatchBuilderCausalBasis(this), evaluationCoordinateRef: basis.coordinateRef });
  }

  /**
   * Reads a write's targets from one cone basis, recording `observed` as what it saw (#1039, #1051), which
   * for a blind write can be less. Its clock still passes every folded tip.
   */
  async prepareConeWriteBasis(targets: ConeWriteTargets, premise: ConeWritePremise, observed: ConeBasis): Promise<void> {
    this._assertNotCommitted();
    if (this._ops.length > 0) {throw new PatchError('Write callback supplied operations before intent lowering', { code: 'E_WRITE_INTENT_PUBLICATION' });}
    await this._captureObservation(observed.writerHeads(), Math.max(this._lamport, premise.basis.frontier.maxLamport() + 1));
    this._removalBasis = await ConeWriteBasis.capture({ reader: premise.reader, basis: premise.basis, targets, policy: this._onDeleteWithData });
  }

  /** The concurrent values this lowered write leaves standing beside its own (#1039). */
  coneWriteRaces(): ConeWriteRaces {
    if (!(this._removalBasis instanceof ConeWriteBasis) || this._observedFrontier === undefined) { return ConeWriteRaces.none(); }
    return ConeWriteRaces.of({
      owners: this._removalBasis.registerOwners, observation: this._observedFrontier, writer: this._writerId, lamport: this._lamport, ops: this._ops,
    });
  }

  private async _prepareObservation(nodeIds: readonly string[]): Promise<void> {
    const cachedRemoval = nodeIds.length > 0 && this._getSnapshotState() !== null;
    if (this._targetRefPath !== null || this._patchJournal === null || (cachedRemoval && this._snapshotFrontier === undefined)) {
      await this._restoreWriterContext();
      return;
    }
    await this._captureObservation(cachedRemoval ? this._snapshotFrontier : undefined, this._lamport);
  }

  private async _captureObservation(selected: ReadonlyMap<string, string> | undefined, ownCandidate: number): Promise<void> {
    if (this._patchJournal === null) { throw new PatchError('A write observation requires a patch journal', { code: 'E_PATCH_NO_STATE' }); }
    const basis = await captureObservedWriteBasis({
      refs: this._persistence, journal: this._patchJournal, graphName: this._graphName,
      writerId: this._writerId, expectedParentSha: this._expectedParentSha,
      ownCandidate, context: this._vv, selectedFrontier: selected,
    });
    this._assertNotCommitted();
    if (this._ops.length > 0) { throw new PatchError('Write changed during observation capture', { code: 'E_WRITE_INTENT_PUBLICATION' }); }
    this._observedFrontier = basis.observation;
    this._vv = this._dotMint.observed(basis.context());
    this._lamport = basis.lamport;
    capturePatchBuilderCausalBasis(this, { ...readPatchBuilderCausalBasis(this), evaluationCoordinateRef: basis.coordinateRef });
  }

  private async _restoreWriterContext(): Promise<void> {
    if (this._patchJournal === null || this._expectedParentSha === null) { return; }
    const context = await readWriterHeadContext(this._patchJournal, this._writerId, this._expectedParentSha);
    this._assertNotCommitted();
    this._vv = this._dotMint.observed(this._vv.merge(context));
  }

  removeNode(nodeId: string): PatchBuilder {
    this._assertNotCommitted();
    this._removals.removeNode(nodeId);
    return this;
  }

  addEdge(from: string, to: string, label: string): PatchBuilder {
    this._assertNotCommitted();
    assertNoReservedBytes(from, 'from node ID');
    assertNoReservedBytes(to, 'to node ID');
    assertNoReservedBytes(label, 'edge label');
    const dot = this._dotMint.issue();
    this._vv.include(dot);
    this._ops.push(new EdgeAdd({ from, to, label, dot }));
    const edgeKey = encodeEdgeKey(from, to, label);
    this._edgesAdded.add(edgeKey);
    this._edgeAddDots.record(edgeKey, dot);
    this._observedOperands.add(from);
    this._observedOperands.add(to);
    this._writes.add(edgeKey);
    return this;
  }

  removeEdge(from: string, to: string, label: string): PatchBuilder {
    this._assertNotCommitted();
    this._removals.removeEdge(from, to, label);
    return this;
  }

  emitEffect<T>(kind: string, payload?: T, options?: { effectId?: string }): string {
    this._assertNotCommitted();
    const effectId = resolveEffectId(kind, options?.effectId, {
      writerId: this._writerId,
      lamport: this._lamport,
      sequence: this._ops.length,
    });
    this.addNode(effectId);
    this.setProperty(effectId, 'kind', kind);
    this.setProperty(effectId, 'writer', this._writerId);
    if (payload !== null && payload !== undefined) {
      this.setProperty(effectId, 'payload', canonicalStringify(payload));
    }
    return effectId;
  }

  setProperty<T>(nodeId: string, key: string, value: T): PatchBuilder {
    this._assertNotCommitted();
    this._properties.setNodeProperty(nodeId, key, value);
    return this;
  }

  setEdgeProperty<T>(from: string, to: string, label: string, key: string, value: T): PatchBuilder {
    this._assertNotCommitted();
    this._properties.setEdgeProperty({ from, to, label, key, value });
    return this;
  }

  /** Attaches a graph reference to `slot` of `owner` (#819). Refusals throw `GraphReferenceError` or `ReferenceOwnershipError`. */
  attachReference(owner: ReferenceOwner, slot: string, reference: GraphReference): PatchBuilder {
    this._assertNotCommitted();
    this._ops.push(this._references.attach(owner, slot, reference));
    const element = PatchBuilderReferenceRuntime.elementOf(owner);
    this._observedOperands.add(element);
    this._writes.add(element);
    return this;
  }

  // ── Content operations ─────────────────────────────────────────────

  async attachContent(
    nodeId: string,
    content: ContentInput,
    metadata?: ContentMetadataInput
  ): Promise<PatchBuilder> {
    this._assertNotCommitted();
    await this._properties.attachNodeContent(nodeId, content, metadata);
    return this;
  }

  clearContent(nodeId: string): PatchBuilder {
    this._assertNotCommitted();
    this._properties.clearNodeContent(nodeId);
    return this;
  }

  /** Internal lowering boundary for payloads authorized by the owning Runtime. */
  attachStagedContent(nodeId: string, payload: ContentAttachmentPayload): PatchBuilder {
    this._assertNotCommitted();
    this._properties.attachStagedNodeContent(nodeId, payload);
    return this;
  }

  /** Includes a pre-staged edge attachment in this patch's atomic publication. */
  attachStagedEdgeContent(edge: ContentAttachmentEdgeWriteTarget, payload: ContentAttachmentPayload): PatchBuilder {
    this._assertNotCommitted();
    this._properties.attachStagedEdgeContent(edge, payload);
    return this;
  }

  async attachEdgeContent(
    from: string,
    to: string,
    label: string,
    content: ContentInput,
    metadata?: ContentMetadataInput
  ): Promise<PatchBuilder> {
    this._assertNotCommitted();
    await this._properties.attachEdgeContent({ from, to, label, content, metadata });
    return this;
  }

  clearEdgeContent(from: string, to: string, label: string): PatchBuilder {
    this._assertNotCommitted();
    this._properties.clearEdgeContent(from, to, label);
    return this;
  }

  // ── Build & Commit ─────────────────────────────────────────────────

  build(): Patch {
    const schema = this._properties.hasEdgeProperties ? 3 : 2;
    const rawOps = this._ops.map((op) => op instanceof PropSet ? op : lowerCanonicalOp(op));
    return new Patch({
      schema,
      writer: this._writerId,
      lamport: this._lamport,
      context: VersionVector.serialize(this._vv),
      ops: rawOps,
      reads: [...this._observedOperands].sort(),
      writes: [...this._writes].sort(),
      entityAdmissions: this._entityAdmissions,
      observedFrontier: this._observedFrontier,
    });
  }

  async commit(): Promise<string> {
    return (await this.commitWithEvidence()).sha;
  }

  /** Commits with storage-retention evidence. A custody attempt names itself on the commit (#1051). */
  async commitWithEvidence(publicationAttempt?: string): Promise<PatchCommitResult> {
    this._assertNotCommitted();
    this._committing = true;
    try {
      const result = await commitPatch({
        persistence: this._persistence, graphName: this._graphName, writerId: this._writerId,
        lamport: this._lamport, vv: this._vv, ops: this._ops, observedOperands: this._observedOperands,
        writes: this._writes, entityAdmissions: this._entityAdmissions, observedFrontier: this._observedFrontier,
        hasEdgeProps: this._properties.hasEdgeProperties, expectedParentSha: this._expectedParentSha,
        targetRefPath: this._targetRefPath, contentAssets: this._properties.contentAssets,
        patchJournal: this._patchJournal, commitMessageCodec: requireCommitMessageCodec(this._commitMessageCodec),
        logger: this._logger, onCommitSuccess: this._onCommitSuccess, publicationAttempt,
      });
      this._committed = true;
      return result;
    } finally {
      this._committing = false;
    }
  }

  get ops(): PatchOp[] {
    return this._ops;
  }
  /** A copy of the patch context; the builder alone advances its own. */
  get versionVector(): VersionVector {
    return this._vv.clone();
  }
  get reads(): ReadonlySet<string> {
    return new Set(this._observedOperands);
  }
  get writes(): ReadonlySet<string> {
    return new Set(this._writes);
  }

  /** Asset handles captured via content attachment operations. */
  get contentAssets(): readonly AssetHandle[] {
    return this._properties.contentAssets;
  }
}
