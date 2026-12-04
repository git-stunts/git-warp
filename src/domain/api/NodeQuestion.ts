import OpticQuestion from './OpticQuestion.ts';

const NODE_PRESENCE_QUESTION = 'node.presence/v1';

/** Asks whether one node is present. Absence is an answer, not a missing reading. */
export default class NodeQuestion extends OpticQuestion {
  readonly name = NODE_PRESENCE_QUESTION;
  readonly subject: string;

  constructor(subject: string) {
    super();
    this.subject = OpticQuestion.requireName(subject, 'A node question needs a subject');
    Object.freeze(this);
  }
}
