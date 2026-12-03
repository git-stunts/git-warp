import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import GraphReferenceObstruction from './GraphReferenceObstruction.ts';
import LiveGraphReference from './LiveGraphReference.ts';

/** The resolver found no root for a live reference: its target is unavailable (#819). */
export default class UnavailableGraphTarget extends GraphReferenceObstruction {
  declare readonly reference: LiveGraphReference;

  constructor(reference: LiveGraphReference) {
    if (!(reference instanceof LiveGraphReference)) {
      throw new GraphReferenceError('Only a live graph reference has a target to resolve', 'E_GRAPH_REFERENCE_INVALID');
    }
    super(reference);
    Object.freeze(this);
  }
}
