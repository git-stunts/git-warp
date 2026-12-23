import WriteRaceError from '../errors/WriteRaceError.ts';

/** Identifies a node as the subject of a lifecycle write race (#1096). */
export default class NodeRaceElement {
  readonly subject: string;

  constructor(subject: string) {
    if (subject.length === 0) {
      throw new WriteRaceError('A node race element names its node subject');
    }
    this.subject = subject;
    Object.freeze(this);
  }
}
