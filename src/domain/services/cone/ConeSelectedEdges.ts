import type ConeRecordKey from './ConeRecordKey.ts';

/**
 * The live edges one selection read found (#816 S2): their edge keys, each
 * once, in the order the blocks list their first live add-dot, and every
 * record key the read opened (directory pages, blocks and address pages).
 */
export default class ConeSelectedEdges {
  readonly edgeKeys: readonly string[];
  readonly recordKeys: readonly ConeRecordKey[];

  constructor(fields: { readonly edgeKeys: readonly string[]; readonly recordKeys: readonly ConeRecordKey[] }) {
    this.edgeKeys = Object.freeze([...new Set(fields.edgeKeys)]);
    this.recordKeys = Object.freeze([...fields.recordKeys]);
    Object.freeze(this);
  }
}
