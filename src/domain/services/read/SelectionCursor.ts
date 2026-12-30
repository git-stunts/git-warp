import ConeRecordError from '../../errors/ConeRecordError.ts';
import GraphOrdinal from '../../retained/GraphOrdinal.ts';
import OrdinalChunk from '../../retained/OrdinalChunk.ts';
import type SelectionGeometry from '../../retained/SelectionGeometry.ts';
import { compareStrings } from '../../utils/StringComparison.ts';

/** The last element a selection emitted, by node id or edge key, and the add that placed it. */
type EmittedElement = { readonly ordinal: GraphOrdinal; readonly id: string };

/**
 * Where the next page of a node or edge selection starts (#816 S4): after the last element the
 * session emitted, which is placed by one of its adds. Two elements can share an add in an old
 * history (#1022), so the position names the element too. Positions are stable because every
 * page of a session reads one basis, and the cursor never leaves the session.
 */
export default class SelectionCursor {
  static readonly START: SelectionCursor = new SelectionCursor(null);

  readonly after: EmittedElement | null;

  private constructor(after: EmittedElement | null) {
    this.after = after;
    Object.freeze(this);
  }

  /** The position after the element `id`, emitted at its add `ordinal`. */
  static past(ordinal: GraphOrdinal, id: string): SelectionCursor {
    if (!(ordinal instanceof GraphOrdinal) || typeof id !== 'string' || id.length === 0) {
      throw new ConeRecordError('A selection cursor needs an ordinal and an element id');
    }
    return new SelectionCursor(Object.freeze({ ordinal, id }));
  }

  /** The chunk the walk starts at, or null to start at the first one. */
  chunk(geometry: SelectionGeometry): OrdinalChunk | null {
    return this.after === null ? null : OrdinalChunk.of(this.after.ordinal, geometry);
  }

  /** The first offset of `chunk` that a later element can have. The walk never returns to an earlier chunk. */
  firstOffset(chunk: OrdinalChunk): number {
    return this.after !== null && chunk.holds(this.after.ordinal) ? chunk.offsetOf(this.after.ordinal) : 0;
  }

  /** True when the session is past the element `id` at `ordinal`. */
  passed(ordinal: GraphOrdinal, id: string): boolean {
    return this.after !== null && this.after.ordinal.equals(ordinal) && compareStrings(id, this.after.id) <= 0;
  }
}
