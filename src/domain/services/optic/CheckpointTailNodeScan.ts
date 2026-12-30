import { encodeDot } from '../../crdt/Dot.ts';
import NodeAdd from '../../types/ops/NodeAdd.ts';
import NodeRemove from '../../types/ops/NodeRemove.ts';
import { EventId } from '../../utils/EventId.ts';
import { normalizeRawOp } from '../OpNormalizer.ts';
import {
  copyNodeLifecycle,
  emptyNodeLifecycle,
  recordNodeAdd,
  recordNodeRemove,
  type NodeLifecycleEvents,
  type NodeLifecycleSource,
} from '../state/NodeLifecycle.ts';
import type { CheckpointTailPatchEntry } from './CheckpointTailOpticSource.ts';

/** How liveness stands after the tail: known, or dependent on dots the checkpoint does not show. */
export type TailNodeLiveness = 'alive' | 'dead' | 'undecided';

/** What the checkpoint says about the node's liveness. */
export type CheckpointNodeLiveness = Readonly<{
  alive: boolean;
  /** The checkpoint's tombstoned dots that the read can see. */
  tombstones: ReadonlySet<string>;
  /** One dot that the checkpoint holds for the node, or null when the read does not have it. */
  birthDot: string | null;
}>;

/**
 * What the tail does to one node: its adds and the removes that name it, in
 * the order they arrive, the dots it adds, and every node dot that the tail
 * removes. A remove deletes the dots that it lists, whichever node it names
 * (#1120), so `removedDots` holds the dots of removes that name another node
 * too. Such a remove does not touch this node's lifecycle records, which the
 * reducers keep for the named node.
 */
export default class CheckpointTailNodeScan {
  readonly #adds: readonly EventId[];
  readonly #removes: readonly EventId[];
  readonly #addedDots: ReadonlySet<string>;
  readonly #removedDots: ReadonlySet<string>;

  private constructor(fields: {
    readonly adds: readonly EventId[];
    readonly removes: readonly EventId[];
    readonly addedDots: ReadonlySet<string>;
    readonly removedDots: ReadonlySet<string>;
  }) {
    this.#adds = fields.adds;
    this.#removes = fields.removes;
    this.#addedDots = fields.addedDots;
    this.#removedDots = fields.removedDots;
    Object.freeze(this);
  }

  /** Scans every add of the node and every remove that lists a dot. */
  static scan(entries: readonly CheckpointTailPatchEntry[], nodeId: string): CheckpointTailNodeScan {
    const adds: EventId[] = [];
    const removes: EventId[] = [];
    const addedDots = new Set<string>();
    const removedDots = new Set<string>();
    for (const entry of entries) {
      entry.patch.ops.forEach((rawOp, opIndex) => {
        const op = normalizeRawOp(rawOp);
        const eventId = new EventId(entry.patch.lamport, entry.patch.writer, entry.sha, opIndex);
        if (isNodeAdd(op, nodeId)) {
          adds.push(eventId);
          addedDots.add(encodeDot(op.dot));
        } else if (isObservedNodeRemove(op)) {
          if (op.node === nodeId) { removes.push(eventId); }
          op.observedDots.forEach((dot) => removedDots.add(dot));
        }
      });
    }
    return new CheckpointTailNodeScan({ adds, removes, addedDots, removedDots });
  }

  hasAdd(): boolean {
    return this.#adds.length > 0;
  }

  /** Whether the tail removes a dot, of this node or of another one. */
  removesDots(): boolean {
    return this.#removedDots.size > 0;
  }

  touchesLifecycle(): boolean {
    return this.#adds.length > 0 || this.#removes.length > 0;
  }

  /** The checkpoint's lifecycle records, or none, with every tail add and remove recorded on top. */
  lifecycleAfter(checkpoint: NodeLifecycleSource | null, nodeId: string): NodeLifecycleEvents {
    const lifecycle = checkpoint === null ? emptyNodeLifecycle() : copyNodeLifecycle(checkpoint);
    this.#adds.forEach((add) => recordNodeAdd(lifecycle, nodeId, add));
    this.#removes.forEach((removal) => recordNodeRemove(lifecycle, nodeId, removal));
    return lifecycle;
  }

  /**
   * Liveness after the tail. A tail add whose dot neither a tail remove
   * observed nor the checkpoint holds a tombstone for keeps the node live;
   * a checkpoint tombstone makes a tail add with that dot dead, as it does
   * in the full state. Without a live tail add, a node that was live at the
   * checkpoint stays live when the tail removes no dot, or when the birth dot
   * survives. If the tail removed the birth dot, only the checkpoint's other
   * dots decide, and the read does not have them.
   */
  livenessAfter(checkpoint: CheckpointNodeLiveness): TailNodeLiveness {
    const survives = (dot: string): boolean => !this.#removedDots.has(dot) && !checkpoint.tombstones.has(dot);
    if (this.#knownDots(checkpoint.birthDot).some(survives)) {
      return 'alive';
    }
    if (!checkpoint.alive) {
      return 'dead';
    }
    return this.removesDots() ? 'undecided' : 'alive';
  }

  /** The dots that the read knows the node holds: the tail's adds and the birth dot. */
  #knownDots(birthDot: string | null): readonly string[] {
    return birthDot === null ? [...this.#addedDots] : [...this.#addedDots, birthDot];
  }
}

type NormalizedOperation = ReturnType<typeof normalizeRawOp>;

function isNodeAdd(op: NormalizedOperation, nodeId: string): op is NodeAdd {
  return op instanceof NodeAdd && op.node === nodeId;
}

/** A remove that lists no dots removes nothing and records nothing. */
export function isObservedNodeRemove(op: NormalizedOperation): op is NodeRemove {
  return op instanceof NodeRemove && op.observedDots.length > 0;
}
