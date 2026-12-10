import ContentOwner from './ContentOwner.ts';
import EdgeQuestion from './EdgeQuestion.ts';
import NodeQuestion from './NodeQuestion.ts';
import OpticQuestion from './OpticQuestion.ts';
import OpticQuestionError from '../errors/OpticQuestionError.ts';

/** Asks for the attachment captured at one node or edge. */
export default class ContentQuestion extends OpticQuestion {
  readonly owner: NodeQuestion | EdgeQuestion;
  readonly contentOwner: ContentOwner;
  readonly name: string;

  constructor(owner: NodeQuestion | EdgeQuestion) {
    super();
    if (!(owner instanceof NodeQuestion || owner instanceof EdgeQuestion)) {
      throw new OpticQuestionError('A content question needs a node or edge owner');
    }
    this.contentOwner = new ContentOwner(owner instanceof NodeQuestion
      ? { kind: 'node', subject: owner.subject }
      : { kind: 'edge', from: owner.from, to: owner.to, label: owner.label });
    this.owner = owner;
    this.name = owner instanceof NodeQuestion ? 'node.content/v1' : 'edge.content/v1';
    Object.freeze(this);
  }
}
