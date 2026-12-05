import ConeRecordError from '../errors/ConeRecordError.ts';
import type { ConeDirection, ConeDotSet } from '../services/cone/ConeRecordKey.ts';
import { decodeEdgeKey } from '../services/KeyCodec.ts';

/** The families of selection index the record trie stores. */
export type SelectionIndexFamily = 'live' | 'out' | 'in' | 'label';

const NO_SUBJECT = '';

/**
 * One selection index of the record trie (#816): which ordinals its blocks
 * and directory records hold.
 *
 * - `live`: the live dots of the node or edge OR-Set (S1).
 * - `out` and `in`: the representatives of every edge that has the subject
 *   node as `from` or `to` (S2, D8, #1288): the least add-dot of each writer
 *   that added the edge. A smaller add-dot of a writer replaces its larger
 *   one (exceptions 1 and 2 of the retained manifests topic); a read opens each named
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

  /**
   * True when this index's subject makes the edge `edgeKey` a member: the
   * `from` node of an `out` index, the `to` node of an `in` index, the label
   * of a label index. The liveness index has no subject and selects every
   * element.
   */
  selects(edgeKey: string): boolean {
    if (this.family === 'live') {
      return true;
    }
    const { from, to, label } = decodeEdgeKey(edgeKey);
    const subjects: Readonly<Record<Exclude<SelectionIndexFamily, 'live'>, string>> = { out: from, in: to, label };
    return subjects[this.family] === this.subject;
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
