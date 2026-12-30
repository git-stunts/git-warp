import type { OpticReadFailureCauseValue } from './OpticReadFailureCause.ts';
import type { CheckpointNodeLifecycleRecord } from './CheckpointShardFactReader.ts';
import type TombstonedDotLimits from '../../artifacts/TombstonedDotLimits.ts';
import { LWWRegister } from '../../crdt/LWW.ts';
import QueryError from '../../errors/QueryError.ts';
import NodeAdd from '../../types/ops/NodeAdd.ts';
import EdgeAdd from '../../types/ops/EdgeAdd.ts';
import EdgeRemove from '../../types/ops/EdgeRemove.ts';
import NodePropSet from '../../types/ops/NodePropSet.ts';
import NodeRemove from '../../types/ops/NodeRemove.ts';
import PropertyClear from '../../types/ops/PropertyClear.ts';
import type { PropValue } from '../../types/PropValue.ts';
import { compareEventIds, EventId } from '../../utils/EventId.ts';
import type LegacyEventId from '../../utils/LegacyEventId.ts';
import { normalizeRawOp } from '../OpNormalizer.ts';
import { isStaleNodeRegisterIn, type NodeLifecycleSource } from '../state/NodeLifecycle.ts';
import CheckpointTailNodeScan, { isObservedNodeRemove, type CheckpointNodeLiveness } from './CheckpointTailNodeScan.ts';
import type { CheckpointTailPatchEntry } from './CheckpointTailOpticSource.ts';

/**
 * What the read knows about the node at the checkpoint. `lifecycle` holds
 * the checkpoint's node lifecycle records, `baseRegisterEvent` the EventId
 * of the node's register for the key when it is not stale (whether or not
 * the node is live), `baseAlive` whether the node is live, and
 * `floatingTombstones` the checkpoint's tombstoned node dots that a tail add
 * of the node can carry: the receipt's tombstones that no entry holds and
 * the tombstoned dots of the node's own record (see NodeLifecycleReceipt
 * and NodeLifecycleRecord). `tombstonedDotLimits` tells which other dots can
 * be tombstoned under another node. `birthDot` is the dot of the node's latest
 * checkpoint add; without it, a tail that removes a dot can leave the read
 * undecided (see CheckpointNodeBirthDot).
 */
export type WitnessedCheckpointNodeLifecycle = {
  readonly kind: 'witnessed';
  readonly lifecycle: NodeLifecycleSource;
  readonly baseRegisterEvent: EventId | LegacyEventId | null;
  readonly baseRegisterCleared?: boolean;
  readonly baseAlive: boolean;
  readonly floatingTombstones: ReadonlySet<string>;
  readonly tombstonedDotLimits: TombstonedDotLimits | null;
  readonly birthDot: string | null;
};

/** A basis without lifecycle records shows no tombstone, and does not tell which dots can have one. */
const UNKNOWN_TOMBSTONES = Object.freeze({ tombstones: new Set<string>(), dotLimits: null });

/**
 * `unwitnessed` means the basis carries no lifecycle records or register
 * EventIds, and a read whose answer depends on them is refused.
 */
export type CheckpointNodeLifecycle =
  | WitnessedCheckpointNodeLifecycle
  | { readonly kind: 'unwitnessed' };

type WinningRegister =
  | { readonly kind: 'checkpoint'; readonly eventId: EventId | LegacyEventId }
  | { readonly kind: 'tail'; readonly eventId: EventId | LegacyEventId; readonly value: PropValue; readonly cleared: boolean };

type NormalizedTailOperation = ReturnType<typeof normalizeRawOp>;
type NeighborhoodTailScope = {
  readonly direction: 'in' | 'out' | 'both';
  readonly labels: readonly string[];
};

export default class CheckpointTailFactReducer {
  private readonly _graphName: string;

  constructor(options: { readonly graphName: string }) {
    this._graphName = options.graphName;
    Object.freeze(this);
  }

  includesNodeLiveness(entry: CheckpointTailPatchEntry, nodeId: string): boolean {
    return entry.patch.ops.some((rawOp) => {
      const op = normalizeRawOp(rawOp);
      return isTargetLifecycleOp(op, nodeId) || isTargetNodeRemove(op, nodeId);
    });
  }

  includesProperty(
    entry: CheckpointTailPatchEntry,
    nodeId: string,
    propertyKey: string,
  ): boolean {
    return entry.patch.ops.some((rawOp) => {
      const op = normalizeRawOp(rawOp);
      return isTargetPropertyOp(op, nodeId, propertyKey) || isTargetLifecycleOp(op, nodeId);
    });
  }

  /** Whether the entry adds a node or removes a node dot: either can change the visibility of an edge. */
  includesNodeMembership(entry: CheckpointTailPatchEntry): boolean {
    return entry.patch.ops.some((rawOp) => {
      const op = normalizeRawOp(rawOp);
      return op instanceof NodeAdd || isObservedNodeRemove(op);
    });
  }

  includesNeighborhood(
    entry: CheckpointTailPatchEntry,
    options: NeighborhoodTailScope & { readonly nodeId: string },
  ): boolean {
    return entry.patch.ops.some((rawOp) => (
      neighborhoodNodeIdsForOperation(normalizeRawOp(rawOp), options).includes(options.nodeId)
    ));
  }

  neighborhoodNodeIds(
    entry: CheckpointTailPatchEntry,
    options: NeighborhoodTailScope,
  ): readonly string[] {
    const nodeIds = new Set<string>();
    for (const rawOp of entry.patch.ops) {
      for (const nodeId of neighborhoodNodeIdsForOperation(normalizeRawOp(rawOp), options)) {
        nodeIds.add(nodeId);
      }
    }
    return Object.freeze([...nodeIds].sort());
  }

  reduceNodeLiveness(options: {
    readonly baseAlive: boolean;
    readonly lifecycle: CheckpointNodeLifecycleRecord;
    readonly tailEntries: readonly CheckpointTailPatchEntry[];
    readonly nodeId: string;
    readonly birthDot: string | null;
  }): boolean {
    this._assertNoNodeRemoves(options.tailEntries, options.nodeId);
    const tail = CheckpointTailNodeScan.scan(options.tailEntries, options.nodeId);
    if (options.lifecycle.kind === 'unwitnessed' && tail.hasAdd()) {
      throwNoBoundedBasis(this._graphName, 'tail-node-add-needs-checkpoint-lifecycle-witnesses');
    }
    return this._decidedLiveness(tail, {
      alive: options.baseAlive,
      ...tombstoneWitness(options.lifecycle),
      birthDot: options.birthDot,
    }) === 'alive';
  }

  reduceProperty(options: {
    readonly baseValue: PropValue | undefined;
    readonly checkpointLifecycle: CheckpointNodeLifecycle;
    readonly tailEntries: readonly CheckpointTailPatchEntry[];
    readonly nodeId: string;
    readonly propertyKey: string;
  }): PropValue | undefined {
    const tailRegister = this._tailPropertyRegister(options);
    const tailNode = CheckpointTailNodeScan.scan(options.tailEntries, options.nodeId);
    const { checkpointLifecycle } = options;
    if (checkpointLifecycle.kind === 'unwitnessed') {
      return this._reduceUnwitnessed(options.baseValue, tailRegister, tailNode);
    }
    const liveness = this._decidedLiveness(tailNode, {
      alive: checkpointLifecycle.baseAlive,
      ...tombstoneWitness(checkpointLifecycle),
      birthDot: checkpointLifecycle.birthDot,
    });
    if (liveness === 'dead') {
      return undefined;
    }
    const lifecycle = tailNode.lifecycleAfter(checkpointLifecycle.lifecycle, options.nodeId);
    const winner = winningRegister(checkpointLifecycle.baseRegisterEvent, tailRegister);
    return winner === null || isStaleNodeRegisterIn(lifecycle, options.nodeId, winner.eventId)
      ? undefined
      : this._visibleValue(winner, options.baseValue, checkpointLifecycle.baseRegisterCleared === true);
  }

  private _visibleValue(
    winner: WinningRegister,
    baseValue: PropValue | undefined,
    baseRegisterCleared: boolean,
  ): PropValue | undefined {
    if (winner.kind === 'tail') {
      return winner.cleared ? undefined : winner.value;
    }
    return baseRegisterCleared ? undefined : this._checkpointValue(baseValue);
  }

  /**
   * The checkpoint register wins and is visible. Its value is in the
   * property shard unless the node was not live at the checkpoint and a
   * tail add made the register visible again.
   */
  private _checkpointValue(baseValue: PropValue | undefined): PropValue {
    if (baseValue === undefined) {
      throwNoBoundedBasis(this._graphName, 'tail-node-add-needs-checkpoint-lifecycle-witnesses');
    }
    return baseValue;
  }

  /**
   * Without the checkpoint's lifecycle records and register EventIds, any
   * tail write or tail add or remove of the node may sort below a checkpoint
   * event and so have an effect the tail alone cannot see. Only a tail that
   * touches neither leaves the checkpoint value standing. A visible value
   * also needs a live node, which a tail remove of another node can end.
   */
  private _reduceUnwitnessed(
    baseValue: PropValue | undefined,
    tailRegister: LWWRegister<PropValue> | null,
    tailNode: CheckpointTailNodeScan,
  ): PropValue | undefined {
    if (tailNode.hasAdd()) {
      throwNoBoundedBasis(this._graphName, 'tail-node-add-needs-checkpoint-lifecycle-witnesses');
    }
    if (tailRegister !== null || tailNode.touchesLifecycle()) {
      throwNoBoundedBasis(this._graphName, 'tail-property-needs-checkpoint-lifecycle-witnesses');
    }
    this._decidedLiveness(tailNode, { alive: baseValue !== undefined, ...UNKNOWN_TOMBSTONES, birthDot: null });
    return baseValue;
  }

  private _decidedLiveness(tailNode: CheckpointTailNodeScan, checkpoint: CheckpointNodeLiveness): 'alive' | 'dead' {
    const liveness = tailNode.livenessAfter(checkpoint);
    if (liveness === 'undecided-remove') {
      throwNoBoundedBasis(this._graphName, 'tail-node-remove-needs-raw-liveness-witnesses');
    }
    if (liveness === 'undecided-add') {
      throwNoBoundedBasis(this._graphName, 'tail-node-add-needs-checkpoint-lifecycle-witnesses');
    }
    return liveness;
  }

  assertNeighborhoodTailStable(
    tailEntries: readonly CheckpointTailPatchEntry[],
  ): void {
    if (tailEntries.length > 0) {
      throwNoBoundedBasis(this._graphName, 'tail-neighborhood-needs-adjacency-witnesses');
    }
  }

  private _assertNoNodeRemoves(entries: readonly CheckpointTailPatchEntry[], nodeId: string): void {
    for (const entry of entries) {
      if (entry.patch.ops.some((op) => isTargetNodeRemove(normalizeRawOp(op), nodeId))) {
        throwNoBoundedBasis(this._graphName, 'tail-node-remove-needs-raw-liveness-witnesses');
      }
    }
  }

  private _tailPropertyRegister(options: {
    readonly tailEntries: readonly CheckpointTailPatchEntry[];
    readonly nodeId: string;
    readonly propertyKey: string;
  }): LWWRegister<PropValue> | null {
    let tailRegister: LWWRegister<PropValue> | null = null;
    for (const entry of options.tailEntries) {
      tailRegister = this._addTailPropertyEntryRegister(tailRegister, entry, options);
    }
    return tailRegister;
  }

  private _addTailPropertyEntryRegister(
    current: LWWRegister<PropValue> | null,
    entry: CheckpointTailPatchEntry,
    options: {
      readonly nodeId: string;
      readonly propertyKey: string;
    },
  ): LWWRegister<PropValue> | null {
    let tailRegister = current;
    for (let opIndex = 0; opIndex < entry.patch.ops.length; opIndex += 1) {
      const rawOp = entry.patch.ops[opIndex];
      if (rawOp !== undefined) {
        tailRegister = this._addTailPropertyOperationRegister({
          current: tailRegister,
          entry,
          nodeId: options.nodeId,
          op: normalizeRawOp(rawOp),
          opIndex,
          propertyKey: options.propertyKey,
        });
      }
    }
    return tailRegister;
  }

  private _addTailPropertyOperationRegister(options: {
    readonly current: LWWRegister<PropValue> | null;
    readonly entry: CheckpointTailPatchEntry;
    readonly nodeId: string;
    readonly op: NormalizedTailOperation;
    readonly opIndex: number;
    readonly propertyKey: string;
  }): LWWRegister<PropValue> | null {
    if (!isTargetPropertyOp(options.op, options.nodeId, options.propertyKey)) {
      return options.current;
    }
    const eventId = new EventId(
      options.entry.patch.lamport,
      options.entry.patch.writer,
      options.entry.sha,
      options.opIndex,
    );
    const incoming = options.op instanceof PropertyClear
      ? LWWRegister.clear<PropValue>(eventId)
      : new LWWRegister(eventId, readScalarTailPropertyValue(options.op, this._graphName));
    return LWWRegister.max(options.current, incoming);
  }
}

/** What the basis shows of the checkpoint's node tombstones. */
function tombstoneWitness(
  lifecycle: CheckpointNodeLifecycleRecord | CheckpointNodeLifecycle,
): Pick<CheckpointNodeLiveness, 'tombstones' | 'dotLimits'> {
  return lifecycle.kind === 'unwitnessed'
    ? UNKNOWN_TOMBSTONES
    : { tombstones: lifecycle.floatingTombstones, dotLimits: lifecycle.tombstonedDotLimits };
}

function isTargetPropertyOp(
  op: NormalizedTailOperation,
  nodeId: string,
  propertyKey: string,
): op is NodePropSet | PropertyClear {
  return (op instanceof NodePropSet || op instanceof PropertyClear)
    && op.node === nodeId
    && op.key === propertyKey;
}

/** An add of the node, or a remove that lists a dot: it can delete a dot of the node, whichever node it names. */
function isTargetLifecycleOp(op: NormalizedTailOperation, nodeId: string): op is NodeAdd | NodeRemove {
  return isTargetNodeAdd(op, nodeId) || isObservedNodeRemove(op);
}

/** The register LWW picks from the checkpoint's register and the tail's writes. */
function winningRegister(
  checkpointEvent: EventId | LegacyEventId | null,
  tailRegister: LWWRegister<PropValue> | null,
): WinningRegister | null {
  if (checkpointEvent !== null
    && (tailRegister === null || compareEventIds(checkpointEvent, tailRegister.eventId) > 0)) {
    return { kind: 'checkpoint', eventId: checkpointEvent };
  }
  return tailRegister === null
    ? null
    : { kind: 'tail', eventId: tailRegister.eventId, value: tailRegister.value, cleared: tailRegister.cleared };
}

function isTargetNodeAdd(
  op: NormalizedTailOperation,
  nodeId: string,
): op is NodeAdd {
  return op instanceof NodeAdd && op.node === nodeId;
}

function isTargetNodeRemove(
  op: NormalizedTailOperation,
  nodeId: string,
): op is NodeRemove {
  return op instanceof NodeRemove && op.node === nodeId;
}

function matchesNeighborhoodLabel(
  op: EdgeAdd | EdgeRemove,
  labels: readonly string[],
): boolean {
  return labels.length === 0 || labels.includes(op.label);
}

function neighborhoodNodeIdsForOperation(
  op: NormalizedTailOperation,
  options: NeighborhoodTailScope,
): readonly string[] {
  if (!isEdgeMutation(op) || !matchesNeighborhoodLabel(op, options.labels)) {
    return [];
  }
  const byDirection: Readonly<Record<NeighborhoodTailScope['direction'], readonly string[]>> = {
    in: [op.to],
    out: [op.from],
    both: op.from === op.to ? [op.from] : [op.from, op.to],
  };
  return byDirection[options.direction];
}

function isEdgeMutation(op: NormalizedTailOperation): op is EdgeAdd | EdgeRemove {
  return op instanceof EdgeAdd || op instanceof EdgeRemove;
}

function readScalarTailPropertyValue(
  op: NodePropSet,
  graphName: string,
): PropValue {
  const { value } = op;
  if (isPrimitiveTailPropertyValue(value) || value instanceof Uint8Array) {
    return value;
  }
  return throwNoBoundedBasis(graphName, 'tail-property-value-needs-parser');
}

function isPrimitiveTailPropertyValue(
  value: NodePropSet['value'],
): value is string | number | boolean | null {
  return value === null
    || typeof value === 'string'
    || typeof value === 'number'
    || typeof value === 'boolean';
}

function throwNoBoundedBasis(graphName: string, reason: OpticReadFailureCauseValue): never {
  throw new QueryError('No bounded checkpoint-tail optic basis is available.', {
    code: QueryError.E_OPTIC_NO_BOUNDED_BASIS,
    context: { graphName, reason },
  });
}
