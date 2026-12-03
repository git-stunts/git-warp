import GraphReferenceError from '../../errors/GraphReferenceError.ts';
import GraphReference from './GraphReference.ts';

/**
 * A reading could not resolve a graph reference (#819). Obstructions are
 * expected outcomes, returned as values; each subclass names one cause.
 */
export default abstract class GraphReferenceObstruction {
  readonly reference: GraphReference;

  protected constructor(reference: GraphReference) {
    if (!(reference instanceof GraphReference)) {
      throw new GraphReferenceError('An obstruction names the graph reference it obstructs', 'E_GRAPH_REFERENCE_INVALID');
    }
    this.reference = reference;
  }
}
