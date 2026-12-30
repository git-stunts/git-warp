import OpticQuestionError from '../errors/OpticQuestionError.ts';
import EdgeSelection from './EdgeSelection.ts';
import PagedOpticQuestion from './PagedOpticQuestion.ts';
import PageSize from './PageSize.ts';

/**
 * Asks for the present edges that meet a selection, one page at a time (#816 S4). Each one is an
 * `OpticEdgeReading` that reports the edge present. A page holds at most `pageSize` readings; a
 * completed page that did not reach the end carries a continuation.
 */
export default class EdgeSelectionQuestion extends PagedOpticQuestion {
  static readonly NAME = 'edge.selection/v1';
  readonly name = EdgeSelectionQuestion.NAME;
  readonly selection: EdgeSelection;

  constructor(selection: EdgeSelection, pageSize: PageSize = PageSize.DEFAULT) {
    super(pageSize);
    if (!(selection instanceof EdgeSelection)) {
      throw new OpticQuestionError('An edge selection question needs an EdgeSelection');
    }
    this.selection = selection;
    Object.freeze(this);
  }

  withPageSize(pageSize: PageSize): EdgeSelectionQuestion {
    return new EdgeSelectionQuestion(this.selection, pageSize);
  }
}
