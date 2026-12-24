import WriteRaceError from '../errors/WriteRaceError.ts';

/** Identifies an edge (from, to, label) as the subject of a lifecycle write race (#1096). */
export default class EdgeRaceElement {
  readonly from: string;
  readonly to: string;
  readonly label: string;

  constructor(fields: { readonly from: string; readonly to: string; readonly label: string }) {
    if (fields.from.length === 0 || fields.to.length === 0 || fields.label.length === 0) {
      throw new WriteRaceError('An edge race element names its from, to, and label');
    }
    this.from = fields.from;
    this.to = fields.to;
    this.label = fields.label;
    Object.freeze(this);
  }
}
