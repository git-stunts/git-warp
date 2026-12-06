import OpticQuestion from './OpticQuestion.ts';

const EDGE_PRESENCE_QUESTION = 'edge.presence/v1';

/**
 * Asks whether one edge is present (#1052, decision D1). It names the edge the way a write
 * does: `from`, `to` and `label`. An edge is present when it is alive and both endpoints are.
 * Absence is an answer, not a missing reading.
 */
export default class EdgeQuestion extends OpticQuestion {
  readonly name = EDGE_PRESENCE_QUESTION;
  readonly from: string;
  readonly to: string;
  readonly label: string;

  constructor(from: string, to: string, label: string) {
    super();
    this.from = OpticQuestion.requireName(from, 'An edge question needs a from node');
    this.to = OpticQuestion.requireName(to, 'An edge question needs a to node');
    this.label = OpticQuestion.requireName(label, 'An edge question needs a label');
    Object.freeze(this);
  }
}
