import OpticQuestionError from '../errors/OpticQuestionError.ts';
import NodeSelection from './NodeSelection.ts';
import PagedOpticQuestion from './PagedOpticQuestion.ts';
import PageSize from './PageSize.ts';

/**
 * Asks for the live nodes that meet a selection, one page at a time (#816 S4). Each one is an
 * `OpticReading` that reports the node present. A page holds at most `pageSize` readings; a
 * completed page that did not reach the end carries a continuation.
 */
export default class NodeSelectionQuestion extends PagedOpticQuestion {
  static readonly NAME = 'node.selection/v1';
  readonly name = NodeSelectionQuestion.NAME;
  readonly selection: NodeSelection;

  constructor(selection: NodeSelection, pageSize: PageSize = PageSize.DEFAULT) {
    super(pageSize);
    if (!(selection instanceof NodeSelection)) {
      throw new OpticQuestionError('A node selection question needs a NodeSelection');
    }
    this.selection = selection;
    Object.freeze(this);
  }

  withPageSize(pageSize: PageSize): NodeSelectionQuestion {
    return new NodeSelectionQuestion(this.selection, pageSize);
  }
}
