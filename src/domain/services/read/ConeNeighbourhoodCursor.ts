import ConeRecordError from '../../errors/ConeRecordError.ts';
import GraphOrdinal from '../../retained/GraphOrdinal.ts';
import type { ConeDirection } from '../cone/ConeRecordKey.ts';

type ConeNeighbourhoodCursorFields = {
  readonly direction: ConeDirection;
  /** The directory page of the direction's adjacency index that lists `member`. */
  readonly page: number;
  /** The member the next page starts at, or null to start at the direction's first member. */
  readonly member: GraphOrdinal | null;
  /** The position, among the edges `member` names that the index selects, of the next edge. */
  readonly owner: number;
};

function isPosition(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * Where the next page of a node's edges starts (#1052): a member of the node's outgoing or
 * incoming adjacency selection index, and an edge that member names. Outgoing edges come
 * first. Members are visited in ordinal order, which is the order of their add-dots by
 * writer and then counter. Positions are stable under one fixed basis, because the pages
 * of a session read at one root.
 */
export default class ConeNeighbourhoodCursor {
  static readonly START: ConeNeighbourhoodCursor = new ConeNeighbourhoodCursor({ direction: 'out', page: 0, member: null, owner: 0 });

  readonly direction: ConeDirection;
  readonly page: number;
  readonly member: GraphOrdinal | null;
  readonly owner: number;

  constructor(fields: ConeNeighbourhoodCursorFields) {
    const { page, member, owner } = fields;
    if (!isPosition(page) || !isPosition(owner) || (member !== null && !(member instanceof GraphOrdinal))) {
      throw new ConeRecordError('A neighbourhood cursor needs a page and owner position, and a member ordinal or null');
    }
    this.direction = fields.direction;
    this.page = page;
    this.member = member;
    this.owner = owner;
    Object.freeze(this);
  }

  /** The cursor at the first member of `direction`. */
  static startOf(direction: ConeDirection): ConeNeighbourhoodCursor {
    return new ConeNeighbourhoodCursor({ direction, page: 0, member: null, owner: 0 });
  }
}
