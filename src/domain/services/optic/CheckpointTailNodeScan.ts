import type NodeLiveDots from '../../artifacts/NodeLiveDots.ts';
import type TombstonedDotLimits from '../../artifacts/TombstonedDotLimits.ts';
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

/**
 * How liveness stands after the tail: known, or dependent on what the
 * checkpoint does not show. `undecided-remove` depends on live dots of the
 * node that the checkpoint does not store, and `undecided-add` on a tombstone that another
 * node can hold for the dot of a tail add.
 */
export type TailNodeLiveness = 'alive' | 'dead' | 'undecided-remove' | 'undecided-add';

/** What the checkpoint says about the node's liveness. */
export type CheckpointNodeLiveness = Readonly<{
  alive: boolean;
  /** The checkpoint's tombstoned dots that the read can see. */
  tombstones: ReadonlySet<string>;
  /** Which dots a tombstone under another node can cover; null when not known. */
  dotLimits: TombstonedDotLimits | null;
  /** The dots that keep the node live, or null when the checkpoint does not store them. */
  liveDots: NodeLiveDots | null;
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

  /** Every node dot that the entries remove, whichever node the remove names. */
  static removedDots(entries: readonly CheckpointTailPatchEntry[]): ReadonlySet<string> {
    return new Set(entries.flatMap((entry) => entry.patch.ops.flatMap((rawOp) => {
      const op = normalizeRawOp(rawOp);
      return isObservedNodeRemove(op) ? op.observedDots : [];
    })));
  }

  /** Every node that the entries add with a dot that they do not remove. */
  static addedNodes(entries: readonly CheckpointTailPatchEntry[]): ReadonlySet<string> {
    const removed = CheckpointTailNodeScan.removedDots(entries);
    return new Set(entries.flatMap((entry) => entry.patch.ops.flatMap((rawOp) => {
      const op = normalizeRawOp(rawOp);
      return op instanceof NodeAdd && !removed.has(encodeDot(op.dot)) ? [op.node] : [];
    })));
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
   * checkpoint stays live while the tail leaves one of its live dots. Dots
   * that the checkpoint does not store leave the read undecided.
   *
   * A tail add whose dot is at or below the limit of its writer can have a
   * tombstone under another node, so it does not decide.
   */
  livenessAfter(checkpoint: CheckpointNodeLiveness): TailNodeLiveness {
    const kept = this.#keepsCheckpointDot(checkpoint);
    const added = [...this.#addedDots].filter((dot) => !this.#removedDots.has(dot) && !checkpoint.tombstones.has(dot));
    if (kept === true || added.some((dot) => checkpoint.dotLimits?.covers(dot) === false)) {
      return 'alive';
    }
    if (kept === 'unknown') {
      return 'undecided-remove';
    }
    return added.length === 0 ? 'dead' : 'undecided-add';
  }

  /** Whether the node was live at the checkpoint and keeps a dot of it. A live node without a stored dot is not known. */
  #keepsCheckpointDot({ alive, liveDots }: CheckpointNodeLiveness): boolean | 'unknown' {
    if (!alive || !this.removesDots()) {
      return alive;
    }
    return liveDots === null || liveDots.dots.length === 0 ? 'unknown' : liveDots.survives(this.#removedDots);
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
