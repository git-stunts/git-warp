import OpticQuestion from './OpticQuestion.ts';

const NODE_PROPERTY_QUESTION = 'node.property/v1';

/** Asks for one property of one node. An absent node or property is an answer. */
export default class NodePropertyQuestion extends OpticQuestion {
  readonly name = NODE_PROPERTY_QUESTION;
  readonly subject: string;
  readonly key: string;

  constructor(subject: string, key: string) {
    super();
    this.subject = OpticQuestion.requireName(subject, 'A property question needs a subject');
    this.key = OpticQuestion.requireName(key, 'A property question needs a key');
    Object.freeze(this);
  }
}
