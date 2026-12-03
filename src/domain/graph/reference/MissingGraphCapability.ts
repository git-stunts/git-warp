import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import GraphCapabilitySet from './GraphCapabilitySet.ts';
import type GraphReference from './GraphReference.ts';
import GraphReferenceObstruction from './GraphReferenceObstruction.ts';

/**
 * The reading's grant lacks traversal tokens that the reference needs; the
 * resolver was not called (#819). It obstructs descent only: the reference,
 * and any ownership fact behind it, stays in place.
 */
export default class MissingGraphCapability extends GraphReferenceObstruction {
  readonly missing: GraphCapabilitySet;

  constructor(reference: GraphReference, missing: GraphCapabilitySet) {
    super(reference);
    if (!(missing instanceof GraphCapabilitySet) || missing.isEmpty()) {
      throw new GraphReferenceError('A missing capability obstruction names at least one missing token', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.missing = missing;
    Object.freeze(this);
  }
}
