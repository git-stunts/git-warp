import ConeRecordError from '../../errors/ConeRecordError.ts';
import type { ConeDirection } from '../cone/ConeRecordKey.ts';

/**
 * Where the next page of a node's edges starts (#1052): a registration position in the
 * node's outgoing or incoming adjacency. Outgoing edges come first. Positions are stable
 * under one fixed basis, because an edge key is registered once and never moves.
 */
export default class ConeNeighbourhoodCursor {
  static readonly START: ConeNeighbourhoodCursor = new ConeNeighbourhoodCursor('out', 0);

  readonly direction: ConeDirection;
  readonly position: number;

  constructor(direction: ConeDirection, position: number) {
    if (!Number.isSafeInteger(position) || position < 0) {
      throw new ConeRecordError('A neighbourhood cursor needs a non-negative integer position');
    }
    this.direction = direction;
    this.position = position;
    Object.freeze(this);
  }
}
