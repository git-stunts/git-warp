import ConeRecordError from '../../errors/ConeRecordError.ts';
import type { ConeDirection } from '../cone/ConeRecordKey.ts';

type TraversalCursorFields = { readonly expanding: number; readonly direction: ConeDirection | null; readonly afterEdgeKey: string | null };

/**
 * Where the next page of a traversal starts (#1052, #1437): the node being expanded, by its
 * place in the session's expansion order; the direction being walked there, or null to start at
 * the node's first direction; and the key of the last edge the session emitted in that direction,
 * or null to start at its first edge. The position is a function of the readings the observer
 * received: it names no record, no ordinal and no place in storage. Positions are stable because
 * every page reads one basis, and the edges of a direction are read in edge key order.
 */
export default class TraversalCursor {
  static readonly START: TraversalCursor = new TraversalCursor({ expanding: 0, direction: null, afterEdgeKey: null });

  readonly expanding: number;
  readonly direction: ConeDirection | null;
  readonly afterEdgeKey: string | null;

  constructor(fields: TraversalCursorFields) {
    if (!Number.isSafeInteger(fields.expanding) || fields.expanding < 0 || !validPosition(fields)) {
      throw new ConeRecordError('A traversal cursor needs an expansion position, and a direction with an edge key, a direction alone, or neither');
    }
    this.expanding = fields.expanding;
    this.direction = fields.direction;
    this.afterEdgeKey = fields.afterEdgeKey;
    Object.freeze(this);
  }
}

function validPosition({ direction, afterEdgeKey }: TraversalCursorFields): boolean {
  if (direction === null) {
    return afterEdgeKey === null;
  }
  return isDirection(direction) && isEdgePosition(afterEdgeKey);
}

function isDirection(direction: ConeDirection): boolean {
  return direction === 'out' || direction === 'in';
}

function isEdgePosition(afterEdgeKey: string | null): boolean {
  return afterEdgeKey === null || (typeof afterEdgeKey === 'string' && afterEdgeKey.length > 0);
}
