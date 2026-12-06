import TraversalApertureError from '../errors/TraversalApertureError.ts';
import EdgeLabelFilter from './EdgeLabelFilter.ts';
import TraversalDirection from './TraversalDirection.ts';

/** The bounds a caller gives a traversal: `maxDepth` is required, and is never infinite. */
export type TraversalBounds = {
  readonly maxDepth: number;
  /** Which edges to follow; outgoing when omitted. */
  readonly direction?: TraversalDirection;
  /** The labels to follow; every label when omitted. */
  readonly labels?: readonly string[];
};

const CREATE_APERTURE = Symbol('create traversal aperture');

type ApertureFields = {
  readonly origin: string;
  readonly maxDepth: number;
  readonly direction: TraversalDirection;
  readonly labels: EdgeLabelFilter;
};

function requireOrigin(origin: string): string {
  if (typeof origin !== 'string' || origin.length === 0) {
    throw new TraversalApertureError('A traversal needs a non-empty origin');
  }
  return origin;
}

function requireDepth(maxDepth: number): number {
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 0) {
    throw new TraversalApertureError('A traversal needs a finite, non-negative integer maxDepth');
  }
  return maxDepth;
}

function requireDirection(direction: TraversalDirection): TraversalDirection {
  if (direction !== TraversalDirection.OUT && direction !== TraversalDirection.IN && direction !== TraversalDirection.BOTH) {
    throw new TraversalApertureError('A traversal direction must be TraversalDirection.OUT, IN or BOTH');
  }
  return direction;
}

/**
 * What a traversal may reach (#1052, traversal rulings 2 and 4): it starts at `origin`, which
 * is at depth 0, follows the edges `direction` and `labels` admit, and expands no node at
 * `maxDepth` or deeper, so every edge it emits is at most `maxDepth` steps from the origin. The
 * aperture is part of the question's identity: a continuation must ask the same one, and the
 * access boundary decides the whole aperture, not only the origin. A grant can also name an
 * aperture, the one it authorizes.
 */
export default class TraversalAperture {
  readonly #origin: string;
  readonly maxDepth: number;
  readonly direction: TraversalDirection;
  readonly labels: EdgeLabelFilter;

  private constructor(create: typeof CREATE_APERTURE, fields: ApertureFields) {
    if (create !== CREATE_APERTURE) {
      throw new TraversalApertureError('Use TraversalAperture.of to create a traversal aperture');
    }
    this.#origin = fields.origin;
    this.maxDepth = fields.maxDepth;
    this.direction = fields.direction;
    this.labels = fields.labels;
    Object.freeze(this);
  }

  static is(aperture: TraversalAperture | undefined): aperture is TraversalAperture {
    return aperture instanceof TraversalAperture && #origin in aperture;
  }

  get origin(): string {
    return this.#origin;
  }

  /** The aperture from `origin` within `bounds`, in canonical form. */
  static of(bounds: TraversalBounds & { readonly origin: string }): TraversalAperture {
    return new TraversalAperture(CREATE_APERTURE, {
      origin: requireOrigin(bounds.origin),
      maxDepth: requireDepth(bounds.maxDepth),
      direction: requireDirection(bounds.direction ?? TraversalDirection.OUT),
      labels: bounds.labels === undefined ? EdgeLabelFilter.ALL : EdgeLabelFilter.of(bounds.labels),
    });
  }

  /** Whether two apertures, either of which may be absent, are the same. */
  static same(left: TraversalAperture | null, right: TraversalAperture | null): boolean {
    return left === null || right === null ? left === right : left.equals(right);
  }

  equals(other: TraversalAperture): boolean {
    return this.origin === other.origin
      && this.maxDepth === other.maxDepth
      && this.direction === other.direction
      && this.labels.equals(other.labels);
  }

  /**
   * What both apertures admit: the smaller depth, the shared directions and the shared labels.
   * Null when they start at different origins or share no direction.
   */
  intersect(other: TraversalAperture): TraversalAperture | null {
    const direction = this.direction.intersect(other.direction);
    if (this.origin !== other.origin || direction === null) {
      return null;
    }
    return new TraversalAperture(CREATE_APERTURE, {
      origin: this.origin,
      maxDepth: Math.min(this.maxDepth, other.maxDepth),
      direction,
      labels: this.labels.intersect(other.labels),
    });
  }
}
