import { Dot } from '../crdt/Dot.ts';
import WarpError from '../errors/WarpError.ts';
import { compareStrings } from '../utils/StringComparison.ts';

/** The most live dots that a checkpoint stores for one node. */
export const NODE_LIVE_DOT_LIMIT = 16;

/**
 * The dots that keep a node live at a checkpoint (#1648), in ascending order.
 *
 * A remove deletes the dots that it lists, whichever node it names. A node
 * stays live while one of its dots is not removed, so a read of a checkpoint
 * and a tail decides from this list. Each add that no remove observed gives a
 * node one more dot, so the list is bounded: a node with more than
 * NODE_LIVE_DOT_LIMIT dots stores that many, and `complete` is false.
 */
export default class NodeLiveDots {
  readonly dots: readonly string[];
  /** Whether the node has no other live dot. */
  readonly complete: boolean;

  constructor({ dots, complete }: Readonly<{ dots: readonly string[]; complete: boolean }>) {
    if (dots.length > NODE_LIVE_DOT_LIMIT || (!complete && dots.length < NODE_LIVE_DOT_LIMIT)) {
      throw invalid(`must list at most ${String(NODE_LIVE_DOT_LIMIT)} dots, and that many when dots are left out`);
    }
    this.dots = requireAscending(dots);
    this.complete = complete;
    Object.freeze(this);
  }

  /** The stored form of all the live dots of a node. */
  static of(dots: Iterable<string>): NodeLiveDots {
    const ascending = [...dots].sort(compareStrings);
    return new NodeLiveDots({
      dots: ascending.slice(0, NODE_LIVE_DOT_LIMIT),
      complete: ascending.length <= NODE_LIVE_DOT_LIMIT,
    });
  }

  /** Whether the node keeps a dot when `removed` is deleted, or 'undecided' when only dots that are left out can tell. */
  survives(removed: ReadonlySet<string>): boolean | 'undecided' {
    return this.dots.some((dot) => !removed.has(dot)) || (this.complete ? false : 'undecided');
  }
}

function requireAscending(dots: readonly string[]): readonly string[] {
  let previous: string | null = null;
  for (const dot of dots) {
    Dot.decode(dot);
    if (previous !== null && previous >= dot) {
      throw invalid('must be strictly ascending');
    }
    previous = dot;
  }
  return Object.freeze([...dots]);
}

function invalid(message: string): WarpError {
  return new WarpError(`Node live dots ${message}`, 'E_INVALID_SHARD');
}
