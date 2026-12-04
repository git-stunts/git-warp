import ConeRecordError from '../../errors/ConeRecordError.ts';
import ConeNeighbourhoodCursor from './ConeNeighbourhoodCursor.ts';

/**
 * Where the next page of a traversal starts (#1052): the node being expanded, by its place in
 * the session's expansion order, and the position inside that node's neighbourhood, or null to
 * start at its first position. The session holds the nodes themselves, so the cursor carries
 * no node identity or topology. Positions are stable because every page reads one basis.
 */
export default class TraversalCursor {
  static readonly START: TraversalCursor = new TraversalCursor({ expanding: 0, within: null });

  readonly expanding: number;
  readonly within: ConeNeighbourhoodCursor | null;

  constructor(fields: { readonly expanding: number; readonly within: ConeNeighbourhoodCursor | null }) {
    if (!Number.isSafeInteger(fields.expanding) || fields.expanding < 0 || (fields.within !== null && !(fields.within instanceof ConeNeighbourhoodCursor))) {
      throw new ConeRecordError('A traversal cursor needs an expansion position, and a neighbourhood cursor or null');
    }
    this.expanding = fields.expanding;
    this.within = fields.within;
    Object.freeze(this);
  }
}
