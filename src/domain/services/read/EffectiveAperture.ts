import type TraversalAperture from '../../api/TraversalAperture.ts';

/**
 * What one traversal page may observe (#1052, traversal ruling 4): the requested aperture
 * intersected with the aperture its grant authorizes. The read evaluates the intersection only
 * when it is the whole request; when the grant authorizes less, the read is refused before it
 * reads, never truncated into an answer to a narrower question. It is decided from the two
 * apertures alone, without reading the graph.
 */
export default class EffectiveAperture {
  readonly requested: TraversalAperture;
  readonly authorized: TraversalAperture;
  /** requested ∩ authorized; null when they start at different origins or share no direction. */
  readonly aperture: TraversalAperture | null;

  constructor(requested: TraversalAperture, authorized: TraversalAperture) {
    this.requested = requested;
    this.authorized = authorized;
    this.aperture = requested.intersect(this.authorized);
    Object.freeze(this);
  }

  /** The aperture the read evaluates: the intersection when it is the whole request; otherwise null, and the read is refused. */
  evaluable(): TraversalAperture | null {
    return this.aperture !== null && this.aperture.equals(this.requested) ? this.aperture : null;
  }
}
