import { type Dot } from "../../crdt/Dot.ts";
import type VersionVector from "../../crdt/VersionVector.ts";
import StateSessionError from "../../errors/StateSessionError.ts";
import type ORSetElementState from "../ORSetElementState.ts";
import type CodecPort from "../../../ports/CodecPort.ts";
import type MaterializationWorkspacePort from "../../../ports/MaterializationWorkspacePort.ts";
import {
  DEPENDENT_ARTIFACT_ADMISSION_MAX_OPERATIONS,
  type default as ArtifactStagingPort,
} from "../../../ports/ArtifactStagingPort.ts";
import StorageRetentionWitness from "../../storage/StorageRetentionWitness.ts";
import type TrieStorePort from "../trie/TrieStorePort.ts";
import TrieCursor from "../trie/TrieCursor.ts";
import TrieFlusher from "../trie/TrieFlusher.ts";
import TrieGeometry from "../trie/TrieGeometry.ts";
import { TRIE_FLUSH_MAX_OPERATIONS_PER_DIRTY_PAGE }
  from "../trie/TrieFlushAdmissionPolicy.ts";
import type FlushResult from "../trie/FlushResult.ts";
import ShadowTrieORSet from "../shadow/ShadowTrieORSet.ts";

import StateSessionCloseResult from "./StateSessionCloseResult.ts";

type StateSessionDependencies = {
  readonly nodeAliveRootOid: string | null;
  readonly edgeAliveRootOid: string | null;
  readonly store: TrieStorePort;
  readonly codec: CodecPort;
  readonly geometry: TrieGeometry;
};

type BoundedStateSessionOpen = Readonly<{
  workspace: MaterializationWorkspacePort;
  maxDirtyPages?: number;
}>;

type DiagnosticStateSessionOpen = Readonly<{
  workspace?: undefined;
  maxDirtyPages?: undefined;
}>;

export type StateSessionOpen = StateSessionDependencies & (
  | BoundedStateSessionOpen
  | DiagnosticStateSessionOpen
);

/** The elements that a settle left without a live dot (#1120). */
export type SettledRemovals = Readonly<{
  nodes: readonly string[];
  edges: readonly string[];
}>;

export type StateSessionPreparedClose = Readonly<{
  roots: StateSessionCloseResult;
  accept(witness: StorageRetentionWitness | null): void;
}>;

type PreparedSessionFlush = Readonly<{
  node: FlushResult;
  edge: FlushResult;
  roots: StateSessionCloseResult;
}>;

const DEFAULT_MAX_DIRTY_PAGES = 1024;

export default class StateSession {
  readonly #nodeAlive: ShadowTrieORSet;
  readonly #edgeAlive: ShadowTrieORSet;
  readonly #workspace: MaterializationWorkspacePort | null;
  readonly #maxDirtyPages: number;
  /** Nodes that a settle ended before its edges failed; the next settle reports them (#1664). */
  readonly #endedNodes: string[] = [];
  #workspaceCheckpointPending = false;
  #closePrepared = false;
  #closed = false;

  constructor(fields: {
    readonly nodeAlive: ShadowTrieORSet;
    readonly edgeAlive: ShadowTrieORSet;
    readonly workspace?: MaterializationWorkspacePort;
    readonly maxDirtyPages: number;
  }) {
    this.#nodeAlive = fields.nodeAlive;
    this.#edgeAlive = fields.edgeAlive;
    this.#workspace = fields.workspace ?? null;
    this.#maxDirtyPages = fields.maxDirtyPages;
    Object.freeze(this);
  }

  static async open(init: StateSessionOpen): Promise<StateSession> {
    validateRootOid("nodeAliveRootOid", init.nodeAliveRootOid);
    validateRootOid("edgeAliveRootOid", init.edgeAliveRootOid);
    validateStore(init.store);
    validateCodec(init.codec);
    validateGeometry(init.geometry);
    validateWorkspace(init.workspace);
    const maxDirtyPages = normalizeMaxDirtyPages(init.maxDirtyPages, init.workspace);

    const nodeCursor = new TrieCursor({
      rootOid: init.nodeAliveRootOid,
      store: init.store,
      geometry: init.geometry,
      codec: init.codec,
    });
    const edgeCursor = new TrieCursor({
      rootOid: init.edgeAliveRootOid,
      store: init.store,
      geometry: init.geometry,
      codec: init.codec,
    });
    const nodeFlusher = new TrieFlusher({
      store: init.store,
      codec: init.codec,
      ...(init.workspace === undefined ? {} : { staging: init.workspace }),
    });
    const edgeFlusher = new TrieFlusher({
      store: init.store,
      codec: init.codec,
      ...(init.workspace === undefined ? {} : { staging: init.workspace }),
    });

    return new StateSession({
      nodeAlive: new ShadowTrieORSet({
        cursor: nodeCursor,
        flusher: nodeFlusher,
      }),
      edgeAlive: new ShadowTrieORSet({
        cursor: edgeCursor,
        flusher: edgeFlusher,
      }),
      ...(init.workspace === undefined ? {} : { workspace: init.workspace }),
      maxDirtyPages,
    });
  }

  async nodeContains(id: string): Promise<boolean> {
    this.#assertOpen();
    return await this.#nodeAlive.contains(id);
  }

  async nodeDots(id: string): Promise<ReadonlySet<string>> {
    this.#assertOpen();
    return await this.#nodeAlive.getDots(id);
  }

  async nodeElementState(id: string): Promise<ORSetElementState | null> {
    this.#assertOpen();
    return await this.#nodeAlive.getElementState(id);
  }

  async edgeContains(key: string): Promise<boolean> {
    this.#assertOpen();
    return await this.#edgeAlive.contains(key);
  }

  async edgeDots(key: string): Promise<ReadonlySet<string>> {
    this.#assertOpen();
    return await this.#edgeAlive.getDots(key);
  }

  async edgeElementState(key: string): Promise<ORSetElementState | null> {
    this.#assertOpen();
    return await this.#edgeAlive.getElementState(key);
  }

  async addNode(id: string, dot: Dot): Promise<void> {
    this.#assertOpen();
    await this.#nodeAlive.add(id, dot);
    await this.#checkpointIfNeeded();
  }

  async addEdge(key: string, dot: Dot): Promise<void> {
    this.#assertOpen();
    await this.#edgeAlive.add(key, dot);
    await this.#checkpointIfNeeded();
  }

  async removeNode(id: string, observedDots: ReadonlySet<string>): Promise<void> {
    this.#assertOpen();
    await this.#nodeAlive.removeElement(id, observedDots);
    await this.#checkpointIfNeeded();
  }

  async removeEdge(key: string, observedDots: ReadonlySet<string>): Promise<void> {
    this.#assertOpen();
    await this.#edgeAlive.removeElement(key, observedDots);
    await this.#checkpointIfNeeded();
  }

  scanNodes(): AsyncIterable<string> {
    this.#assertOpen();
    return this.#nodeAlive.scan();
  }

  scanNodeElementStates(): AsyncIterable<ORSetElementState> {
    this.#assertOpen();
    return this.#nodeAlive.scanElementStates();
  }

  scanEdges(): AsyncIterable<string> {
    this.#assertOpen();
    return this.#edgeAlive.scan();
  }

  scanEdgeElementStates(): AsyncIterable<ORSetElementState> {
    this.#assertOpen();
    return this.#edgeAlive.scanElementStates();
  }

  async compact(includedVV: VersionVector): Promise<void> {
    this.#assertOpen();
    if (this.#workspace !== null) {
      throw new StateSessionError(
        "Bounded StateSession compaction requires resumable subtree checkpoints",
        { code: "E_STATE_SESSION_INPUT" },
      );
    }
    await this.#nodeAlive.compact(includedVV);
    await this.#edgeAlive.compact(includedVV);
    await this.#checkpointIfNeeded();
  }

  /** Mutated pages awaiting flush; this is not a total resident-memory metric. */
  dirtyPageCount(): number {
    return this.#nodeAlive.dirtyPageCount() + this.#edgeAlive.dirtyPageCount();
  }

  /**
   * Pages in memory, dirty and clean. A tombstone scan adds at most the clean
   * pages of one path, and the dirty pages below `maxDirtyPages` (#1655).
   */
  residentPageCount(): number {
    return this.#nodeAlive.residentPageCount() + this.#edgeAlive.residentPageCount();
  }

  /**
   * Gives the session every tombstoned dot of the state that it starts
   * from (#1120). A remove is by dot, and the trie can hold a tombstone
   * under the element that the remove named while the add arrives under
   * another element. With these dots, such an add arrives tombstoned, and
   * a session on retained roots does not scan them for tombstones. The
   * caller does this before the first add or remove.
   */
  adoptTombstones(tombstones: {
    readonly nodeDots: Iterable<string>;
    readonly edgeDots: Iterable<string>;
  }): void {
    this.#assertOpen();
    this.#nodeAlive.adoptTombstones(tombstones.nodeDots);
    this.#edgeAlive.adoptTombstones(tombstones.edgeDots);
  }

  /**
   * Stores each tombstone of a remove under every element that holds the
   * dot, and returns the elements that this leaves without a live dot
   * (#1120). `close` and `prepareClose` settle by themselves. A caller that
   * bounds a flush admission from `dirtyPageCount()` settles first, because
   * a settle can dirty pages. A settle checkpoints the dirty pages as an add
   * does, when they reach `maxDirtyPages` (#1655).
   */
  async settle(): Promise<SettledRemovals> {
    this.#assertOpen();
    return await this.#settle();
  }

  /**
   * Leaf scans that the session paid for tombstones (#1120): one for each
   * trie whose tombstones it had to learn before an add, and one for each
   * trie that a settle scanned.
   */
  leafScanCount(): number {
    return this.#nodeAlive.leafScanCount() + this.#edgeAlive.leafScanCount();
  }

  async close(): Promise<StateSessionCloseResult> {
    this.#assertOpen();
    await this.#settle();
    const roots = await this.#flushAndRetain();
    this.#closed = true;
    return roots;
  }

  /**
   * Terminates a failed session without flushing or retaining its pending pages.
   *
   * The workspace owns cleanup for any pages already staged before the failure.
   */
  abort(): void {
    this.#closed = true;
    this.#closePrepared = false;
  }

  async prepareClose(staging?: ArtifactStagingPort): Promise<StateSessionPreparedClose> {
    this.#assertOpen();
    this.#closePrepared = true;
    try {
      // A caller with a staging scope is inside a workspace admission, and a
      // checkpoint there would wait for that admission to end. It settles first.
      await (staging === undefined ? this.#settle() : this.#settleWithoutCheckpoint());
      const prepared = staging === undefined
        ? await this.#prepareFlush()
        : await this.#prepareFlushWithStaging(staging);
      let accepted = false;
      return Object.freeze({
        roots: prepared.roots,
        accept: (witness: StorageRetentionWitness | null) => {
          if (accepted) {
            throw new StateSessionError(
              "StateSession prepared close was already accepted",
              { code: "E_STATE_SESSION_CLOSED" },
            );
          }
          requireFinalRetentionWitness(prepared.roots, witness);
          this.#acceptFlush(prepared);
          accepted = true;
          this.#closed = true;
        },
      });
    } catch (raw) {
      this.#closePrepared = false;
      throw raw;
    }
  }

  /** Settles both tries before the dirty pages of the final flush are counted. */
  async #settle(): Promise<SettledRemovals> {
    const checkpoint = async (): Promise<void> => { await this.#checkpointIfNeeded(); };
    this.#endedNodes.push(...await this.#nodeAlive.settle(checkpoint));
    const edges = await this.#edgeAlive.settle(checkpoint);
    return Object.freeze({ nodes: this.#endedNodes.splice(0), edges });
  }

  async #settleWithoutCheckpoint(): Promise<void> {
    await this.#nodeAlive.settle();
    await this.#edgeAlive.settle();
  }

  async #checkpointIfNeeded(): Promise<void> {
    if (
      !this.#workspaceCheckpointPending &&
      this.dirtyPageCount() < this.#maxDirtyPages
    ) {
      return;
    }
    await this.#flushAndRetain();
  }

  async #flushAndRetain(): Promise<StateSessionCloseResult> {
    const prepared = await this.#prepareFlush();
    if (this.#workspaceCheckpointPending && this.#workspace !== null) {
      const witness = await this.#workspace.checkpoint({
        nodeAliveRoot: prepared.roots.nodeAliveRootOid,
        edgeAliveRoot: prepared.roots.edgeAliveRootOid,
      });
      requireWorkspaceWitness(prepared.roots, witness);
    }
    this.#acceptFlush(prepared);
    return prepared.roots;
  }

  async #prepareFlush(): Promise<PreparedSessionFlush> {
    const admissionOperations = this.dirtyPageCount() *
      TRIE_FLUSH_MAX_OPERATIONS_PER_DIRTY_PAGE;
    if (
      this.#workspace?.admitDependentArtifacts !== undefined &&
      admissionOperations > 0 &&
      admissionOperations <= DEPENDENT_ARTIFACT_ADMISSION_MAX_OPERATIONS
    ) {
      return await this.#workspace.admitDependentArtifacts(
        async (staging) => await this.#prepareFlushWithStaging(staging),
        {
          maxOperations: admissionOperations,
          retain: preparedSessionRootHandles,
        },
      );
    }
    return await this.#prepareFlushWithStaging();
  }

  async #prepareFlushWithStaging(
    staging?: ArtifactStagingPort,
  ): Promise<PreparedSessionFlush> {
    const nodeFlush = await this.#nodeAlive.prepareFlush(staging);
    if (!nodeFlush.isClean()) {
      this.#workspaceCheckpointPending = true;
    }
    const edgeFlush = await this.#edgeAlive.prepareFlush(staging);
    if (!edgeFlush.isClean()) {
      this.#workspaceCheckpointPending = true;
    }
    const roots = new StateSessionCloseResult({
      nodeAliveRootOid: nodeFlush.rootOid,
      edgeAliveRootOid: edgeFlush.rootOid,
    });
    return Object.freeze({ node: nodeFlush, edge: edgeFlush, roots });
  }

  #acceptFlush(prepared: PreparedSessionFlush): void {
    this.#nodeAlive.acceptFlush(prepared.node);
    this.#edgeAlive.acceptFlush(prepared.edge);
    this.#workspaceCheckpointPending = false;
  }

  #assertOpen(): void {
    if (this.#closed || this.#closePrepared) {
      throw new StateSessionError(
        "StateSession is closed",
        { code: "E_STATE_SESSION_CLOSED" },
      );
    }
  }
}

function preparedSessionRootHandles(prepared: PreparedSessionFlush): readonly string[] {
  const handles: string[] = [];
  if (prepared.roots.nodeAliveRootOid !== null) {
    handles.push(prepared.roots.nodeAliveRootOid);
  }
  if (prepared.roots.edgeAliveRootOid !== null) {
    handles.push(prepared.roots.edgeAliveRootOid);
  }
  return Object.freeze(handles);
}

function validateRootOid(name: string, rootOid: string | null): void {
  if (rootOid === null) {
    return;
  }
  if (typeof rootOid !== "string" || rootOid.length === 0) {
    throw new StateSessionError(
      `StateSession ${name} must be null or a non-empty string; received ${String(rootOid)}`,
      {
        code: "E_STATE_SESSION_INPUT",
        context: { field: name, rootOid },
      },
    );
  }
}

function validateStore(store: TrieStorePort): void {
  if (
    typeof store.readLeaf !== "function" ||
    typeof store.readBranch !== "function" ||
    typeof store.writeLeaf !== "function" ||
    typeof store.writeBranch !== "function"
  ) {
    throw new StateSessionError(
      "StateSession requires a TrieStorePort with read/write methods",
      {
        code: "E_STATE_SESSION_INPUT",
        context: { field: "store" },
      },
    );
  }
}

function validateCodec(codec: CodecPort): void {
  if (
    typeof codec.encode !== "function" ||
    typeof codec.decode !== "function"
  ) {
    throw new StateSessionError(
      "StateSession requires a CodecPort with encode/decode methods",
      {
        code: "E_STATE_SESSION_INPUT",
        context: { field: "codec" },
      },
    );
  }
}

function validateGeometry(geometry: TrieGeometry): void {
  if (!(geometry instanceof TrieGeometry)) {
    throw new StateSessionError(
      "StateSession requires a TrieGeometry instance",
      {
        code: "E_STATE_SESSION_INPUT",
        context: { field: "geometry" },
      },
    );
  }
}

function validateWorkspace(workspace: MaterializationWorkspacePort | undefined): void {
  if (workspace === undefined) {
    return;
  }
  if (
    typeof workspace.checkpoint !== "function" ||
    typeof workspace.promote !== "function" ||
    typeof workspace.release !== "function"
  ) {
    throw new StateSessionError(
      "StateSession workspace must provide checkpoint/promote/release methods",
      {
        code: "E_STATE_SESSION_INPUT",
        context: { field: "workspace" },
      },
    );
  }
}

function normalizeMaxDirtyPages(
  value: number | undefined,
  workspace: MaterializationWorkspacePort | undefined,
): number {
  if (workspace === undefined && value !== undefined) {
    throw new StateSessionError(
      "StateSession maxDirtyPages requires a materialization workspace",
      {
        code: "E_STATE_SESSION_INPUT",
        context: { field: "maxDirtyPages" },
      },
    );
  }
  const normalized = value ?? (workspace === undefined
    ? Number.MAX_SAFE_INTEGER
    : DEFAULT_MAX_DIRTY_PAGES);
  if (!Number.isSafeInteger(normalized) || normalized <= 0) {
    throw new StateSessionError(
      `StateSession maxDirtyPages must be a positive safe integer; received ${String(normalized)}`,
      {
        code: "E_STATE_SESSION_INPUT",
        context: { field: "maxDirtyPages", value: normalized },
      },
    );
  }
  return normalized;
}

function requireWorkspaceWitness(
  roots: StateSessionCloseResult,
  witness: Awaited<ReturnType<MaterializationWorkspacePort["checkpoint"]>>,
): void {
  if (
    (roots.nodeAliveRootOid !== null || roots.edgeAliveRootOid !== null) &&
    !isPinnedWorkspaceWitness(witness)
  ) {
    throw new StateSessionError(
      "StateSession workspace did not witness retained non-empty roots",
      { code: "E_STATE_SESSION_STRUCTURE" },
    );
  }
}

function isPinnedWorkspaceWitness(
  witness: Awaited<ReturnType<MaterializationWorkspacePort["checkpoint"]>>,
): witness is StorageRetentionWitness {
  return witness instanceof StorageRetentionWitness &&
    witness.policy === "evictable" &&
    witness.reachability === "anchored" &&
    witness.root.kind === "root-set";
}

function requireFinalRetentionWitness(
  roots: StateSessionCloseResult,
  witness: StorageRetentionWitness | null,
): void {
  if (roots.nodeAliveRootOid === null && roots.edgeAliveRootOid === null) {
    return;
  }
  if (
    !(witness instanceof StorageRetentionWitness) ||
    witness.reachability !== "anchored" ||
    witness.root.kind !== "cache-set"
  ) {
    throw new StateSessionError(
      "StateSession final materialization did not witness retained non-empty roots",
      { code: "E_STATE_SESSION_STRUCTURE" },
    );
  }
}
