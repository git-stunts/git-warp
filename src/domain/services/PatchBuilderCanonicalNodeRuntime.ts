import PatchError from '../errors/PatchError.ts';
import NodeAdd from '../types/ops/NodeAdd.ts';
import NodePropSet from '../types/ops/NodePropSet.ts';
import NodeRemove from '../types/ops/NodeRemove.ts';
import PropertyClear from '../types/ops/PropertyClear.ts';
import type { PatchOp } from '../types/ops/unions.ts';
import type { PropValue } from '../types/PropValue.ts';
import { compareStrings } from '../utils/StringComparison.ts';
import { isUnsetMarker, type UnsetMarker } from '../api/UnsetMarker.ts';
import type BoundedNodeRemovalBasis from './BoundedNodeRemovalBasis.ts';
import type ConeWriteBasis from './cone/ConeWriteBasis.ts';
import type { WarpState } from './JoinReducer.ts';
import NodePropertyProjection from './NodePropertyProjection.ts';
import { assertNoReservedBytes } from './PatchBuilderValidation.ts';

type PatchBuilderCanonicalNodeRuntimeOptions = {
  readonly getSnapshotState: () => WarpState | null;
  readonly getWriteBasis: () => BoundedNodeRemovalBasis | ConeWriteBasis | null;
  readonly ops: readonly PatchOp[];
  readonly nodesAdded: ReadonlySet<string>;
  readonly nodesRemoved: ReadonlySet<string>;
  readonly observedOperands: Set<string>;
  readonly writes: Set<string>;
  readonly addNode: (nodeId: string) => void;
  readonly setProperty: (nodeId: string, key: string, value: PropValue) => void;
  readonly clearProperty: (nodeId: string, key: string) => void;
};

/**
 * Lowers canonical `node.create`, `node.put`, and `node.patch` intents onto a
 * `PatchBuilder`, combining observed basis state with earlier in-batch
 * operations so atomic multi-intent batches stay consistent (#1451).
 */
export default class PatchBuilderCanonicalNodeRuntime {
  readonly #options: PatchBuilderCanonicalNodeRuntimeOptions;

  constructor(options: PatchBuilderCanonicalNodeRuntimeOptions) {
    this.#options = Object.freeze({ ...options });
    Object.freeze(this);
  }

  createNode(nodeId: string, props?: Readonly<Record<string, PropValue>>): void {
    assertNoReservedBytes(nodeId, 'nodeId');
    this.#options.observedOperands.add(nodeId);
    if (this.#isNodeAlive(nodeId)) {
      throw new PatchError(`Node '${nodeId}' already exists`, {
        code: 'E_PATCH_NODE_ALREADY_EXISTS',
        context: { nodeId },
      });
    }
    this.#options.addNode(nodeId);
    if (props !== undefined) {
      for (const [key, value] of sortedEntries(props)) {
        this.#options.setProperty(nodeId, key, value);
      }
    }
  }

  putNode(nodeId: string, props: Readonly<Record<string, PropValue>>): void {
    assertNoReservedBytes(nodeId, 'nodeId');
    const observedKeys = this.#visibleKeys(nodeId);
    this.#options.observedOperands.add(nodeId);
    this.#options.writes.add(nodeId);
    if (!this.#isAddedAndAliveInBatch(nodeId)) {
      this.#options.addNode(nodeId);
    }
    const entries = sortedEntries(props);
    const nextKeySet = new Set(entries.map(([key]) => key));
    for (const [key, value] of entries) {
      this.#options.setProperty(nodeId, key, value);
    }
    const keysToClear = [...observedKeys]
      .filter((key) => !nextKeySet.has(key))
      .sort(compareStrings);
    for (const key of keysToClear) {
      this.#options.clearProperty(nodeId, key);
    }
  }

  patchNode(nodeId: string, props: Readonly<Record<string, PropValue | UnsetMarker>>): void {
    assertNoReservedBytes(nodeId, 'nodeId');
    this.#options.observedOperands.add(nodeId);
    if (!this.#isNodeAlive(nodeId)) {
      throw new PatchError(`Cannot patch missing node '${nodeId}'`, {
        code: 'E_PATCH_ENTITY_NOT_FOUND',
        context: { nodeId },
      });
    }
    this.#options.writes.add(nodeId);
    for (const [key, value] of sortedEntries(props)) {
      if (isUnsetMarker(value)) {
        this.#options.clearProperty(nodeId, key);
      } else {
        this.#options.setProperty(nodeId, key, value);
      }
    }
  }

  #isAddedAndAliveInBatch(nodeId: string): boolean {
    if (!this.#options.nodesAdded.has(nodeId)) {
      return false;
    }
    if (!this.#options.nodesRemoved.has(nodeId)) {
      return true;
    }
    return this.#latestBatchLifecycle(nodeId) === 'alive';
  }

  #isNodeAlive(nodeId: string): boolean {
    const inBatch = this.#latestBatchLifecycle(nodeId);
    if (inBatch !== null) {
      return inBatch === 'alive';
    }
    const state = this.#options.getSnapshotState();
    if (state !== null) {
      return state.nodeAlive.contains(nodeId);
    }
    return this.#options.getWriteBasis()?.containsNode(nodeId) === true;
  }

  #latestBatchLifecycle(nodeId: string): 'alive' | 'removed' | null {
    const added = this.#options.nodesAdded.has(nodeId);
    const removed = this.#options.nodesRemoved.has(nodeId);
    if (added !== removed) {
      return added ? 'alive' : 'removed';
    }
    return added ? scanLatestNodeLifecycle(this.#options.ops, nodeId) : null;
  }

  #visibleKeys(nodeId: string): Set<string> {
    const keys = new Set<string>(this.#baselineVisibleKeys(nodeId));
    for (const op of this.#options.ops) {
      applyOpToVisibleKeys(op, nodeId, keys);
    }
    return keys;
  }

  #baselineVisibleKeys(nodeId: string): readonly string[] {
    const state = this.#options.getSnapshotState();
    if (state !== null) {
      if (!state.nodeAlive.contains(nodeId)) {
        return Object.freeze([]);
      }
      return Object.freeze(
        NodePropertyProjection.forNode(state, nodeId).map((record) => record.key.toString()),
      );
    }
    const basis = this.#options.getWriteBasis();
    return basis === null ? Object.freeze([]) : basis.visibleNodeKeys(nodeId);
  }
}

function scanLatestNodeLifecycle(ops: readonly PatchOp[], nodeId: string): 'alive' | 'removed' | null {
  let state: 'alive' | 'removed' | null = null;
  for (const op of ops) {
    state = nodeLifecycleStep(op, nodeId, state);
  }
  return state;
}

function nodeLifecycleStep(
  op: PatchOp,
  nodeId: string,
  current: 'alive' | 'removed' | null,
): 'alive' | 'removed' | null {
  if (op instanceof NodeAdd && op.node === nodeId) {
    return 'alive';
  }
  if (op instanceof NodeRemove && op.node === nodeId) {
    return 'removed';
  }
  return current;
}

function sortedEntries<T>(record: Readonly<Record<string, T>>): ReadonlyArray<readonly [string, T]> {
  return Object.entries(record).sort(([left], [right]) => compareStrings(left, right));
}

function applyOpToVisibleKeys(op: PatchOp, nodeId: string, keys: Set<string>): void {
  if (op instanceof NodeRemove && op.node === nodeId) {
    keys.clear();
    return;
  }
  if (op instanceof PropertyClear && op.node === nodeId) {
    keys.delete(op.key);
    return;
  }
  recordSetVisibleKey(op, nodeId, keys);
}

function recordSetVisibleKey(op: PatchOp, nodeId: string, keys: Set<string>): void {
  if (op instanceof NodePropSet && op.node === nodeId) {
    keys.add(op.key);
  }
}
