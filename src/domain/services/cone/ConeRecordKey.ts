import RouteKey from '../../orset/route/RouteKey.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import { FIELD_SEPARATOR } from '../KeyCodec.ts';
import type OrdinalChunk from '../../retained/OrdinalChunk.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';

/** The record families of a cone record trie. */
export type ConeRecordFamily = 'node' | 'edge' | 'dot' | 'admission' | 'selection' | 'reference';

/** The OR-Set a dot belongs to: node membership or edge membership. */
export type ConeDotSet = 'node' | 'edge';

/** The adjacency direction of an edge key relative to a node. */
export type ConeDirection = 'out' | 'in';

const FAMILIES: ReadonlySet<string> = new Set(['node', 'edge', 'dot', 'admission', 'selection', 'reference']);

/** Where one selection directory lies: an index and an OR-Set. */
export type ConeSelectionDirectoryAddress = {
  readonly index: SelectionIndex;
  readonly set: ConeDotSet;
};

/** Where one leaf of a selection directory lies: the directory, and the chunk that ends the leaf, null for the tail. */
export type ConeSelectionLeafAddress = ConeSelectionDirectoryAddress & { readonly end: OrdinalChunk | null };

/** Where one selection block lies: an index, and one block of one chunk of a writer's dots of one kind and segment. */
export type ConeSelectionBlockAddress = {
  readonly index: SelectionIndex;
  readonly set: ConeDotSet;
  readonly writerId: string;
  readonly segment: number;
  readonly chunk: number;
  readonly block: number;
};
const ROUTE_PATTERN = /^[0-9a-f]{64}$/u;

/**
 * Address of one record in a cone record trie.
 *
 * A key is the family plus the full BLAKE3 route key (hex) of the record's
 * identity string, the same routing the retained property-root profile uses
 * (`MaterializationPropertyProfile`). Identities never contain NUL, so the
 * composite identities of dot pages and selection records join their parts
 * with it. A selection index's family fixes how many parts follow it.
 */
export default class ConeRecordKey {
  readonly family: ConeRecordFamily;
  readonly route: string;

  constructor(family: ConeRecordFamily, route: string) {
    if (!FAMILIES.has(family)) {
      throw new ConeRecordError(`Unknown cone record family ${String(family)}`);
    }
    if (!ROUTE_PATTERN.test(route)) {
      throw new ConeRecordError('Cone record route must be 64 lowercase hex characters', { context: { route } });
    }
    this.family = family;
    this.route = route;
    Object.freeze(this);
  }

  /** The key of a node's record. */
  static forNode(nodeId: string): ConeRecordKey {
    return new ConeRecordKey('node', routeOf([nodeId]));
  }

  /** The key of an edge's record, by its encoded edge key. */
  static forEdge(edgeKey: string): ConeRecordKey {
    return new ConeRecordKey('edge', routeOf([edgeKey]));
  }

  /** The key of one page of a writer's dot claims in one OR-Set. */
  static forDotPage(set: ConeDotSet, writerId: string, pageIndex: number): ConeRecordKey {
    return new ConeRecordKey('dot', routeOf([set, writerId, String(pageIndex)]));
  }

  /** The key of a writer's entity admission tally: how many admissions its chain has indexed. */
  static forAdmissionTally(writerId: string): ConeRecordKey {
    return new ConeRecordKey('admission', routeOf(['tally', writerId]));
  }

  /** The key of a writer's entity admission at `ordinal` in its chain's admission order. */
  static forAdmission(writerId: string, ordinal: number): ConeRecordKey {
    return new ConeRecordKey('admission', routeOf(['entry', writerId, String(ordinal)]));
  }

  /** The key of one selection block (#816): the members of one index in one block of an ordinal chunk. */
  static forSelectionBlock(address: ConeSelectionBlockAddress): ConeRecordKey {
    const { index, set, writerId, segment, chunk, block } = address;
    return new ConeRecordKey('selection', routeOf(['block', ...index.parts(), set, writerId, String(segment), String(chunk), String(block)]));
  }

  /** The key of a selection directory's root (#1292): the ends of its leaves before the tail. */
  static forSelectionDirectoryRoot(address: ConeSelectionDirectoryAddress): ConeRecordKey {
    return new ConeRecordKey('selection', routeOf(['directory-root', ...address.index.parts(), address.set]));
  }

  /**
   * The key of one leaf of a selection directory (#1292): a leaf by the
   * chunk that ends it, the tail by the index and OR-Set alone.
   */
  static forSelectionDirectoryLeaf(address: ConeSelectionLeafAddress): ConeRecordKey {
    const { index, set, end } = address;
    if (end === null) {
      return new ConeRecordKey('selection', routeOf(['directory-tail', ...index.parts(), set]));
    }
    const { segment } = end;
    return new ConeRecordKey('selection', routeOf(['directory-leaf', ...index.parts(), set, segment.writerId, String(segment.index), String(end.index)]));
  }

  /** SPIKE #1344: the key of the node at hex route prefix `path` of a recursively bounded selection directory. */
  static forSelectionDirectoryNode(address: ConeSelectionDirectoryAddress, path: string): ConeRecordKey {
    return new ConeRecordKey('selection', routeOf(['directory-node', ...address.index.parts(), address.set, `/${path}`]));
  }

  /** The key of a node's graph-reference record (#819): its facts, its incident edges' facts and its live values. */
  static forNodeReferences(nodeId: string): ConeRecordKey {
    return new ConeRecordKey('reference', routeOf(['node', nodeId]));
  }

  /** The key of an edge's graph-reference record (#819), by its encoded edge key. */
  static forEdgeReferences(edgeKey: string): ConeRecordKey {
    return new ConeRecordKey('reference', routeOf(['edge', edgeKey]));
  }

  /** Stable text form, used as a map key. */
  toString(): string {
    return `${this.family}/${this.route}`;
  }

  equals(other: ConeRecordKey): boolean {
    return other.family === this.family && other.route === this.route;
  }
}

function routeOf(parts: readonly string[]): string {
  return RouteKey.fromElement(parts.join(FIELD_SEPARATOR)).toHex();
}
