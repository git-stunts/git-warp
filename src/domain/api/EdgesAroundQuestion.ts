import OpticQuestion from './OpticQuestion.ts';
import PageSize from './PageSize.ts';
import PageSizeError from '../errors/PageSizeError.ts';

const EDGES_AROUND_QUESTION = 'node.edges-around/v1';

/**
 * Asks for the edges around one node, one page at a time (#1052, decision D1). Each present
 * edge, outgoing or incoming, is one `OpticEdgeReading`. A page holds at most `pageSize`
 * readings; a completed page that did not reach the end carries a continuation.
 */
export default class EdgesAroundQuestion extends OpticQuestion {
  readonly name = EDGES_AROUND_QUESTION;
  readonly subject: string;
  readonly pageSize: PageSize;

  constructor(subject: string, pageSize: PageSize = PageSize.DEFAULT) {
    super();
    this.subject = OpticQuestion.requireName(subject, 'An edges-around question needs a subject');
    if (!(pageSize instanceof PageSize)) {
      throw new PageSizeError('An edges-around question needs a PageSize');
    }
    this.pageSize = pageSize;
    Object.freeze(this);
  }
}
