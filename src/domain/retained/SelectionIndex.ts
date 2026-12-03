import ConeRecordError from '../errors/ConeRecordError.ts';
import type { ConeDirection, ConeDotSet } from '../services/cone/ConeRecordKey.ts';

/** The families of selection index the record trie stores. */
export type SelectionIndexFamily = 'live' | 'out' | 'in' | 'label';

const NO_SUBJECT = '';

/**
 * One selection index of the record trie (#816): which ordinals its blocks
 * and directory pages hold.
 *
 * - `live`: the live dots of the node or edge OR-Set (S1).
 * - `out` and `in`: the representatives of every edge that has the subject
 *   node as `from` or `to` (S2, D8, #1288): the first add-dot of each writer
 *   that added the edge. Membership only grows; a read opens each named
 *   edge's record to keep the live edges.
 * - `label`: the representatives of every edge with the subject label (S2, M1).
 *
 * Only `live` holds node ordinals; the other families hold edge ordinals.
 */
export default class SelectionIndex {
  readonly family: SelectionIndexFamily;
  /** The node of an adjacency index or the label of a label index; empty for liveness. */
  readonly subject: string;

  static readonly #liveness = new SelectionIndex('live', NO_SUBJECT);

  private constructor(family: SelectionIndexFamily, subject: string) {
    this.family = family;
    this.subject = subject;
    Object.freeze(this);
  }

  /** The liveness index of both OR-Sets. */
  static liveness(): SelectionIndex {
    return SelectionIndex.#liveness;
  }

  /** The edges registered with `nodeId` as `from` (`out`) or `to` (`in`). */
  static adjacency(direction: ConeDirection, nodeId: string): SelectionIndex {
    if (direction !== 'out' && direction !== 'in') {
      throw new ConeRecordError('A selection adjacency index needs the direction out or in', { context: { direction: String(direction) } });
    }
    if (typeof nodeId !== 'string' || nodeId.length === 0) {
      throw new ConeRecordError('A selection adjacency index needs a node id');
    }
    return new SelectionIndex(direction, nodeId);
  }

  /** The edges whose label is `label`. */
  static label(label: string): SelectionIndex {
    if (typeof label !== 'string') {
      throw new ConeRecordError('A selection label index needs a label string');
    }
    return new SelectionIndex('label', label);
  }

  /** True when this index holds ordinals of `set`. */
  holds(set: ConeDotSet): boolean {
    return this.family === 'live' ? set === 'node' || set === 'edge' : set === 'edge';
  }

  /** The identity parts a record key routes on: the family, then the subject when there is one. */
  parts(): readonly string[] {
    return Object.freeze(this.family === 'live' ? [this.family] : [this.family, this.subject]);
  }

  equals(other: SelectionIndex): boolean {
    return other.family === this.family && other.subject === this.subject;
  }

  toString(): string {
    return this.parts().join('/');
  }
}
