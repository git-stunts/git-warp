import RouteKey from '../orset/route/RouteKey.ts';
import { FIELD_SEPARATOR } from '../services/KeyCodec.ts';
import type OrdinalChunk from './OrdinalChunk.ts';

/**
 * Leading route bits that must be zero for a chunk to end a directory leaf
 * (#1292). A chunk ends a leaf with probability 2^-4, so a leaf lists 16
 * entries on average: the leaf target. Changing it changes every stored leaf,
 * so it is part of the record-trie layout.
 */
export const SELECTION_LEAF_BOUNDARY_BITS = 4;

/** Entries a directory leaf lists on average. */
export const SELECTION_LEAF_TARGET = 2 ** SELECTION_LEAF_BOUNDARY_BITS;

/**
 * The content-defined boundary of selection directory leaves (#1292, #1281
 * C2).
 *
 * A chunk ends a leaf when the leading bits of the BLAKE3 route of its own
 * identity are zero. The rule reads only the chunk, so a new entry changes
 * only the leaf it lands in, and splits that leaf in two when it is itself a
 * boundary: no entry before or after it moves to another leaf. The leaves
 * are therefore a function of the entry set, whatever the order in which
 * the entries arrived.
 *
 * The rule has no maximum leaf length. A cut forced at a maximum would
 * depend on the entry's position, would move when an entry arrives before
 * it, and would leave a leaf record that only some fold orders wrote. A leaf
 * therefore lists a geometric number of entries: 16 on average, more than
 * 16k with probability (15/16)^(16k), about e^-k.
 */
export default class SelectionLeafBoundary {
  /** True when `chunk` is the last entry of its leaf. */
  static ends(chunk: OrdinalChunk): boolean {
    const identity = ['selection-leaf-boundary', chunk.segment.kind, chunk.segment.writerId, String(chunk.segment.index), String(chunk.index)];
    return RouteKey.fromElement(identity.join(FIELD_SEPARATOR)).nibbleAt(0, SELECTION_LEAF_BOUNDARY_BITS) === 0;
  }
}
