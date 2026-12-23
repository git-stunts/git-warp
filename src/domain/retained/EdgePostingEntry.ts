import ConeRecordError from '../errors/ConeRecordError.ts';

/** Constructor fields of an edge posting entry. */
export type EdgePostingEntryFields = {
  readonly edgeKey: string;
  /** True when the edge record has an add dot that no remove observed. */
  readonly live: boolean;
};

/**
 * One edge an edge posting list names (#1437), and whether its record is
 * alive. A list names an edge once its record has an add dot, and keeps the
 * entry when the edge is removed, because the store replaces records and
 * never deletes one. Add dots only grow, so the entries of a list are a
 * function of the edge records, whatever order the patches fold in.
 */
export default class EdgePostingEntry {
  readonly edgeKey: string;
  readonly live: boolean;

  constructor(fields: EdgePostingEntryFields) {
    if (typeof fields.edgeKey !== 'string' || fields.edgeKey.length === 0 || typeof fields.live !== 'boolean') {
      throw new ConeRecordError('An edge posting entry needs an edge key and its liveness', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    this.edgeKey = fields.edgeKey;
    this.live = fields.live;
    Object.freeze(this);
  }

  equals(other: EdgePostingEntry): boolean {
    return other.edgeKey === this.edgeKey && other.live === this.live;
  }
}
