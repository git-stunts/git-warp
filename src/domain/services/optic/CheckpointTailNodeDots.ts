import type NodeLiveDots from '../../artifacts/NodeLiveDots.ts';
import type TombstonedDotLimits from '../../artifacts/TombstonedDotLimits.ts';
import { encodeDot } from '../../crdt/Dot.ts';
import NodeAdd from '../../types/ops/NodeAdd.ts';
import NodeRemove from '../../types/ops/NodeRemove.ts';
import { normalizeRawOp } from '../OpNormalizer.ts';
import type { CheckpointTailPatchEntry } from './CheckpointTailOpticSource.ts';

/**
 * How liveness stands after the tail: known, or dependent on what the
 * checkpoint does not show. `undecided-remove` depends on live dots of the
 * node that the checkpoint does not store, and `undecided-add` on a tombstone
 * that another node can hold for the dot of a tail add.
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

const NO_DOTS: ReadonlySet<string> = new Set();

/**
 * The node dots that the tail adds, by node, and every node dot that it
 * removes. A remove deletes the dots that it lists, whichever node it names
 * (#1120), so the removed dots have no node.
 *
 * One pass over the tail makes it, and it then decides the liveness of each
 * node without another pass. A read makes it once for all its pages.
 */
export default class CheckpointTailNodeDots {
  readonly #added: ReadonlyMap<string, ReadonlySet<string>>;
  readonly #removed: ReadonlySet<string>;

  private constructor(added: ReadonlyMap<string, ReadonlySet<string>>, removed: ReadonlySet<string>) {
    this.#added = added;
    this.#removed = removed;
    Object.freeze(this);
  }

  static of(entries: readonly CheckpointTailPatchEntry[]): CheckpointTailNodeDots {
    const added = new Map<string, Set<string>>();
    const removed = new Set<string>();
    for (const op of entries.flatMap((entry) => entry.patch.ops.map(normalizeRawOp))) {
      if (op instanceof NodeAdd) {
        added.set(op.node, (added.get(op.node) ?? new Set()).add(encodeDot(op.dot)));
      } else if (op instanceof NodeRemove) {
        op.observedDots.forEach((dot) => removed.add(dot));
      }
    }
    return new CheckpointTailNodeDots(added, removed);
  }

  /** Whether the tail removes a dot, of any node. */
  removesDots(): boolean {
    return this.#removed.size > 0;
  }

  /** Every node that the tail adds with a dot that it does not remove. */
  addedNodes(): ReadonlySet<string> {
    return new Set([...this.#added.keys()].filter((nodeId) => this.#survivingAdds(nodeId).length > 0));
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
  livenessOf(nodeId: string, checkpoint: CheckpointNodeLiveness): TailNodeLiveness {
    const kept = this.#keepsCheckpointDot(checkpoint);
    const added = this.#survivingAdds(nodeId).filter((dot) => !checkpoint.tombstones.has(dot));
    if (kept === true || added.some((dot) => checkpoint.dotLimits?.covers(dot) === false)) {
      return 'alive';
    }
    if (kept === 'undecided') {
      return 'undecided-remove';
    }
    return added.length === 0 ? 'dead' : 'undecided-add';
  }

  #survivingAdds(nodeId: string): readonly string[] {
    return [...this.#added.get(nodeId) ?? NO_DOTS].filter((dot) => !this.#removed.has(dot));
  }

  /** Whether the node was live at the checkpoint and keeps a dot of it. A live node without a stored dot is undecided. */
  #keepsCheckpointDot({ alive, liveDots }: CheckpointNodeLiveness): boolean | 'undecided' {
    if (!alive || !this.removesDots()) {
      return alive;
    }
    return liveDots === null || liveDots.dots.length === 0 ? 'undecided' : liveDots.survives(this.#removed);
  }
}
