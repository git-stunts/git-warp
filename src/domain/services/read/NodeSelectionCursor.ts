import ConeRecordError from '../../errors/ConeRecordError.ts';
import GraphOrdinal from '../../retained/GraphOrdinal.ts';
import OrdinalChunk from '../../retained/OrdinalChunk.ts';
import type SelectionGeometry from '../../retained/SelectionGeometry.ts';
import { compareStrings } from '../../utils/StringComparison.ts';

/** The last node a selection emitted, and the add that placed it. */
type EmittedNode = { readonly ordinal: GraphOrdinal; readonly nodeId: string };

/**
 * Where the next page of a node selection starts (#816 S4): after the last node the session
 * emitted, which is placed by its earliest live add. Two nodes can share an add in an old
 * history (#1022), so the position names the node too. Positions are stable because every
 * page of a session reads one basis, and the cursor never leaves the session.
 */
export default class NodeSelectionCursor {
  static readonly START: NodeSelectionCursor = new NodeSelectionCursor(null);

  readonly after: EmittedNode | null;

  private constructor(after: EmittedNode | null) {
    this.after = after;
    Object.freeze(this);
  }

  /** The position after the node `nodeId`, emitted at its add `ordinal`. */
  static past(ordinal: GraphOrdinal, nodeId: string): NodeSelectionCursor {
    if (!(ordinal instanceof GraphOrdinal) || ordinal.kind !== 'node' || typeof nodeId !== 'string' || nodeId.length === 0) {
      throw new ConeRecordError('A node selection cursor needs a node ordinal and a node id');
    }
    return new NodeSelectionCursor(Object.freeze({ ordinal, nodeId }));
  }

  /** The chunk the walk starts at, or null to start at the first one. */
  chunk(geometry: SelectionGeometry): OrdinalChunk | null {
    return this.after === null ? null : OrdinalChunk.of(this.after.ordinal, geometry);
  }

  /** The first offset of `chunk` that a later node can have. The walk never returns to an earlier chunk. */
  firstOffset(chunk: OrdinalChunk): number {
    return this.after !== null && chunk.holds(this.after.ordinal) ? chunk.offsetOf(this.after.ordinal) : 0;
  }

  /** True when the session is past the node `nodeId` at `ordinal`. */
  passed(ordinal: GraphOrdinal, nodeId: string): boolean {
    return this.after !== null && this.after.ordinal.equals(ordinal) && compareStrings(nodeId, this.after.nodeId) <= 0;
  }
}
