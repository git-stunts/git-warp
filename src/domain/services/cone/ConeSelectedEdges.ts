import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import type ConeRecordKey from './ConeRecordKey.ts';

/**
 * The live edges one selection read found (#816 S2): their records, each
 * once, in the order the blocks list their first representative, and every
 * record key the read opened (directory records, blocks, address pages and the
 * record of each edge the index named, live or not).
 */
export default class ConeSelectedEdges {
  readonly edges: readonly ConeEdgeRecord[];
  readonly recordKeys: readonly ConeRecordKey[];

  constructor(fields: { readonly edges: readonly ConeEdgeRecord[]; readonly recordKeys: readonly ConeRecordKey[] }) {
    this.edges = Object.freeze([...fields.edges]);
    this.recordKeys = Object.freeze([...fields.recordKeys]);
    Object.freeze(this);
  }

  /** The live edges' keys, in the same order. */
  get edgeKeys(): readonly string[] {
    return Object.freeze(this.edges.map((edge) => edge.edgeKey));
  }
}
