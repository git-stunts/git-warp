import ConeRecordError from '../errors/ConeRecordError.ts';

type EdgePostingChangeFields = {
  readonly edgeKey: string;
  readonly prior: 'unlisted' | 'listed';
  readonly liveness: 'live' | 'dead';
};

/**
 * What one fold does to one edge of a posting list (#1437): it lists the
 * edge for the first time, or it flips the liveness of a listed edge.
 */
export default class EdgePostingChange {
  readonly edgeKey: string;
  /** Whether the list named the edge before the fold. */
  readonly prior: 'unlisted' | 'listed';
  /** The edge record after the fold. */
  readonly liveness: 'live' | 'dead';

  constructor(fields: EdgePostingChangeFields) {
    if (typeof fields.edgeKey !== 'string' || fields.edgeKey.length === 0 || !isPrior(fields.prior) || !isLiveness(fields.liveness)) {
      throw new ConeRecordError('An edge posting change needs an edge key, whether the edge was listed, and its liveness', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    this.edgeKey = fields.edgeKey;
    this.prior = fields.prior;
    this.liveness = fields.liveness;
    Object.freeze(this);
  }

  /** True when the list named the edge before the fold. */
  get wasListed(): boolean {
    return this.prior === 'listed';
  }

  /** True when the edge record is alive after the fold. */
  get live(): boolean {
    return this.liveness === 'live';
  }
}

function isPrior(value: string): boolean {
  return value === 'unlisted' || value === 'listed';
}

function isLiveness(value: string): boolean {
  return value === 'live' || value === 'dead';
}
