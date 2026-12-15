import ConeRecordError from '../../errors/ConeRecordError.ts';
import GraphOrdinal from '../../retained/GraphOrdinal.ts';
import SelectionDirectoryRoute from '../../retained/SelectionDirectoryRoute.ts';
import type { ConeDirection } from '../cone/ConeRecordKey.ts';

type ConeNeighbourhoodCursorFields = {
  readonly direction: ConeDirection;
  /** The route prefix of the directory bucket that lists the member. */
  readonly path: string;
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
 * of a session read at one root, and the cursor never leaves the session.
 */
export default class ConeNeighbourhoodCursor {
  static readonly START: ConeNeighbourhoodCursor = new ConeNeighbourhoodCursor({ direction: 'out', path: '', member: null, owner: 0 });

  readonly direction: ConeDirection;
  readonly path: string;
  readonly member: GraphOrdinal | null;
  readonly owner: number;

  constructor(fields: ConeNeighbourhoodCursorFields) {
    const { path, member, owner } = fields;
    if (!validPath(path) || !isPosition(owner) || (member !== null && !(member instanceof GraphOrdinal))) {
      throw new ConeRecordError('A neighbourhood cursor needs a directory path and owner position, and a member ordinal or null');
    }
    this.direction = fields.direction;
    this.path = path;
    this.member = member;
    this.owner = owner;
    Object.freeze(this);
  }

  /** The cursor at the first member of `direction`. */
  static startOf(direction: ConeDirection): ConeNeighbourhoodCursor {
    return new ConeNeighbourhoodCursor({ direction, path: '', member: null, owner: 0 });
  }
}

function validPath(path: string): boolean {
  return /^[0-3]*$/u.test(path) && path.length <= SelectionDirectoryRoute.maxDepth('ordinal');
}
