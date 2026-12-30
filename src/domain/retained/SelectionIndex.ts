import ConeRecordError from '../errors/ConeRecordError.ts';
import type { ConeDirection, ConeDotSet } from '../services/cone/ConeRecordKey.ts';
import { decodeEdgeKey } from '../services/KeyCodec.ts';

/** The families of selection index the record trie stores. */
export type SelectionIndexFamily = 'live' | 'out' | 'in' | 'label' | 'property' | 'content';

const NO_SUBJECT = '';
/** The families that hold one block set for each OR-Set and name no subject. */
const WITHOUT_SUBJECT: ReadonlySet<SelectionIndexFamily> = new Set(['live', 'content']);
/** The families that hold ordinals of both OR-Sets; every other family holds edge ordinals only. */
const OF_BOTH_SETS: ReadonlySet<SelectionIndexFamily> = new Set(['live', 'property', 'content']);
/** The presence families (S3): their blocks are found through one directory for each OR-Set. */
const PRESENCE: ReadonlySet<SelectionIndexFamily> = new Set(['property', 'content']);
const PRESENCE_DIRECTORY = 'presence';

/** Names one selection directory: its family, then the subject, which is empty for a family without one. */
export type SelectionDirectoryName = readonly [family: string, subject: string];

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
 * - `property`: the elements that show the subject property key (S3, #1293):
 *   every add-dot of such a node, the representatives of such an edge.
 * - `content`: the elements that show byte content (S3, #1293), with the
 *   same dots. It is not the content handle's property key: a content clear leaves
 *   that property present with the value null.
 *
 * `live`, `property` and `content` hold node or edge ordinals; the other
 * families hold edge ordinals only.
 */
export default class SelectionIndex {
  readonly family: SelectionIndexFamily;
  /** The node of an adjacency index, the label of a label index or the key of a property index; empty for the other families. */
  readonly subject: string;

  static readonly #liveness = new SelectionIndex('live', NO_SUBJECT);
  static readonly #content = new SelectionIndex('content', NO_SUBJECT);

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

  /** The elements that show the property `key`. */
  static property(key: string): SelectionIndex {
    if (typeof key !== 'string' || key.length === 0) {
      throw new ConeRecordError('A selection property index needs a property key');
    }
    return new SelectionIndex('property', key);
  }

  /** The elements that show byte content. */
  static content(): SelectionIndex {
    return SelectionIndex.#content;
  }

  /** True for a property or content index, whose blocks the shared presence directory lists. */
  isPresence(): boolean {
    return PRESENCE.has(this.family);
  }

  /** True when this index holds ordinals of `set`. */
  holds(set: ConeDotSet): boolean {
    return set === 'edge' || (set === 'node' && OF_BOTH_SETS.has(this.family));
  }

  /**
   * True when this index's subject makes the edge `edgeKey` a member: the
   * `from` node of an `out` index, the `to` node of an `in` index, the label
   * of a label index. The liveness index has no subject and selects every
   * element. A presence index refuses: an edge key does not say which
   * registers the edge shows.
   */
  selects(edgeKey: string): boolean {
    if (this.family === 'live') {
      return true;
    }
    if (this.isPresence()) {
      throw new ConeRecordError('A presence index does not select by edge key', { context: { index: this.toString() } });
    }
    const { from, to, label } = decodeEdgeKey(edgeKey);
    const subjects = new Map<SelectionIndexFamily, string>([['out', from], ['in', to], ['label', label]]);
    return subjects.get(this.family) === this.subject;
  }

  /** The identity parts a record key routes on: the family, then the subject when there is one. */
  parts(): readonly string[] {
    return Object.freeze(WITHOUT_SUBJECT.has(this.family) ? [this.family] : [this.family, this.subject]);
  }

  /**
   * The directory that lists this index's chunks. Every presence index of
   * an OR-Set shares one, so its cost does not grow with the number of
   * property keys (#1281 C3c); every other index has its own.
   */
  directory(): SelectionDirectoryName {
    const name: SelectionDirectoryName = this.isPresence() ? [PRESENCE_DIRECTORY, NO_SUBJECT] : [this.family, this.subject];
    return Object.freeze(name);
  }

  equals(other: SelectionIndex): boolean {
    return other.family === this.family && other.subject === this.subject;
  }

  toString(): string {
    return this.parts().join('/');
  }
}
