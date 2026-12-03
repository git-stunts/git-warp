import type GraphReference from './GraphReference.ts';
import GraphReferenceObstruction from './GraphReferenceObstruction.ts';

/** This runtime does not read roots in the reference's handle schema; the resolver was not called (#819). */
export default class UnsupportedGraphReferenceSchema extends GraphReferenceObstruction {
  constructor(reference: GraphReference) {
    super(reference);
    Object.freeze(this);
  }
}
