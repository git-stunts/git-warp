import TraversalApertureError from '../errors/TraversalApertureError.ts';
import PagedOpticQuestion from './PagedOpticQuestion.ts';
import PageSize from './PageSize.ts';
import TraversalAperture from './TraversalAperture.ts';

const TRAVERSAL_QUESTION = 'node.traverse/v1';

/**
 * Asks for a bounded breadth-first traversal from one node, one page at a time (#1052,
 * traversal rulings). Each edge the aperture admits is one `OpticEdgeReading` with its depth;
 * a page holds at most `pageSize` of them. Reaching `maxDepth` completes the traversal.
 */
export default class TraversalQuestion extends PagedOpticQuestion {
  readonly name = TRAVERSAL_QUESTION;
  /** The origin, which the access boundary sees as the request's subject. */
  readonly subject: string;
  readonly aperture: TraversalAperture;

  constructor(aperture: TraversalAperture, pageSize: PageSize = PageSize.DEFAULT) {
    super(pageSize);
    if (!(aperture instanceof TraversalAperture)) {
      throw new TraversalApertureError('A traversal question needs a TraversalAperture');
    }
    this.subject = aperture.origin;
    this.aperture = aperture;
    Object.freeze(this);
  }

  withPageSize(pageSize: PageSize): TraversalQuestion {
    return new TraversalQuestion(this.aperture, pageSize);
  }
}
