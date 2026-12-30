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
import CheckpointTailNodeDots, { type CheckpointNodeLiveness, type TailNodeLiveness } from './CheckpointTailNodeDots.ts';
import type { CheckpointTailPatchEntry } from './CheckpointTailOpticSource.ts';

/**
 * What the tail does to one node: its adds and the removes that name it, in
 * the order they arrive, and the node dots of the tail. A remove that names
 * another node can delete a dot of this one (#1120). Such a remove does not touch this node's lifecycle records, which the
 * reducers keep for the named node.
 */
export default class CheckpointTailNodeScan {
  readonly #adds: readonly EventId[];
  readonly #removes: readonly EventId[];
  readonly #nodeId: string;
  readonly #dots: CheckpointTailNodeDots;

  private constructor(fields: {
    readonly adds: readonly EventId[];
    readonly removes: readonly EventId[];
    readonly nodeId: string;
    readonly dots: CheckpointTailNodeDots;
  }) {
    this.#adds = fields.adds;
    this.#removes = fields.removes;
    this.#nodeId = fields.nodeId;
    this.#dots = fields.dots;
    Object.freeze(this);
  }

  /** Scans every add of the node and every remove that lists a dot. */
  static scan(entries: readonly CheckpointTailPatchEntry[], nodeId: string): CheckpointTailNodeScan {
    const adds: EventId[] = [];
    const removes: EventId[] = [];
    for (const entry of entries) {
      entry.patch.ops.forEach((rawOp, opIndex) => {
        const op = normalizeRawOp(rawOp);
        const eventId = new EventId(entry.patch.lamport, entry.patch.writer, entry.sha, opIndex);
        if (isNodeAdd(op, nodeId)) {
          adds.push(eventId);
        } else if (isObservedNodeRemove(op) && op.node === nodeId) {
          removes.push(eventId);
        }
      });
    }
    return new CheckpointTailNodeScan({ adds, removes, nodeId, dots: CheckpointTailNodeDots.of(entries) });
  }

  hasAdd(): boolean {
    return this.#adds.length > 0;
  }

  /** Whether the tail removes a dot, of this node or of another one. */
  removesDots(): boolean {
    return this.#dots.removesDots();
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

  /** Liveness after the tail; see CheckpointTailNodeDots. */
  livenessAfter(checkpoint: CheckpointNodeLiveness): TailNodeLiveness {
    return this.#dots.livenessOf(this.#nodeId, checkpoint);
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
