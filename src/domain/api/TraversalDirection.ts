import TraversalApertureError from '../errors/TraversalApertureError.ts';

/** The name of a traversal direction, for display and for the access boundary. */
export type TraversalDirectionName = 'out' | 'in' | 'both';

/** One adjacency direction a walk reads: a node's outgoing or incoming edges. */
export type TraversalWalk = 'out' | 'in';

/** The adjacency directions a direction walks: at least one, in walk order. */
export type TraversalWalks = readonly [TraversalWalk, ...TraversalWalk[]];

const CREATE_DIRECTION = Symbol('create traversal direction');

const OUT_WALKS: TraversalWalks = ['out'];
const IN_WALKS: TraversalWalks = ['in'];
const BOTH_WALKS: TraversalWalks = ['out', 'in'];

/**
 * Which edges a traversal follows from each node it expands (#1052, traversal ruling 2):
 * outgoing edges (`OUT`, the default), incoming edges against their direction (`IN`), or both
 * (`BOTH`, outgoing first). There are exactly three, so compare them by identity.
 */
export default class TraversalDirection {
  static readonly OUT: TraversalDirection = new TraversalDirection(CREATE_DIRECTION, 'out', Object.freeze(OUT_WALKS));
  static readonly IN: TraversalDirection = new TraversalDirection(CREATE_DIRECTION, 'in', Object.freeze(IN_WALKS));
  static readonly BOTH: TraversalDirection = new TraversalDirection(CREATE_DIRECTION, 'both', Object.freeze(BOTH_WALKS));

  readonly name: TraversalDirectionName;
  /** The adjacency directions a node's expansion walks, in walk order. */
  readonly walks: TraversalWalks;

  private constructor(create: typeof CREATE_DIRECTION, name: TraversalDirectionName, walks: TraversalWalks) {
    if (create !== CREATE_DIRECTION) {
      throw new TraversalApertureError('Use TraversalDirection.OUT, IN or BOTH');
    }
    this.name = name;
    this.walks = walks;
    Object.freeze(this);
  }

  /** The directions both follow, or null when they share none. */
  intersect(other: TraversalDirection): TraversalDirection | null {
    const shared = this.walks.filter((walk) => other.walks.includes(walk));
    return [TraversalDirection.OUT, TraversalDirection.IN, TraversalDirection.BOTH]
      .find((direction) => direction.walks.length === shared.length && shared.every((walk) => direction.walks.includes(walk))) ?? null;
  }
}

Object.freeze(TraversalDirection);
