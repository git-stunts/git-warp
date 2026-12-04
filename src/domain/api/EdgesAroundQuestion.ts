import OpticQuestion from './OpticQuestion.ts';
import PagedOpticQuestion from './PagedOpticQuestion.ts';
import PageSize from './PageSize.ts';

const EDGES_AROUND_QUESTION = 'node.edges-around/v1';

/**
 * Asks for the edges around one node, one page at a time (#1052, decision D1). Each present
 * edge, outgoing or incoming, is one `OpticEdgeReading`. A page holds at most `pageSize`
 * readings; a completed page that did not reach the end carries a continuation.
 */
export default class EdgesAroundQuestion extends PagedOpticQuestion {
  readonly name = EDGES_AROUND_QUESTION;
  readonly subject: string;

  constructor(subject: string, pageSize: PageSize = PageSize.DEFAULT) {
    super(pageSize);
    this.subject = OpticQuestion.requireName(subject, 'An edges-around question needs a subject');
    Object.freeze(this);
  }

  withPageSize(pageSize: PageSize): EdgesAroundQuestion {
    return new EdgesAroundQuestion(this.subject, pageSize);
  }
}
