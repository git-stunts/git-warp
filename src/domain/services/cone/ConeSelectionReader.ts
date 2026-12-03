import type ConeRecordStorePort from '../../../ports/ConeRecordStorePort.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import type GraphOrdinal from '../../retained/GraphOrdinal.ts';
import OrdinalAddressPage from '../../retained/OrdinalAddressPage.ts';
import OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import OrdinalGeometry from '../../retained/OrdinalGeometry.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import ConeRecordKey from './ConeRecordKey.ts';
import ConeSelectedEdges from './ConeSelectedEdges.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';
import type ConeRoot from './ConeRoot.ts';
import ConeSelectionDirectory from './ConeSelectionDirectory.ts';

/**
 * Reads the live edges of one adjacency or label index under a root (#816
 * S2, D8, #1288).
 *
 * It opens the index's directory pages, then each block its masks mark. Each
 * member is an edge's representative (the first add-dot of a writer that
 * added it), which may be dead while the edge lives through a later add, so
 * it resolves each member through its address page (#815) to the edge it
 * names and opens that edge's record, which decides liveness. The cost
 * follows the index's blocks and the edges it names, never the graph: no
 * complete state, no scan.
 */
export default class ConeSelectionReader {
  readonly #store: ConeRecordStorePort;
  readonly #addresses = OrdinalGeometry.dotPages();

  constructor(store: ConeRecordStorePort) {
    this.#store = store;
  }

  /** The live edges `index` holds under `root`. */
  async liveEdges(root: ConeRoot, index: SelectionIndex): Promise<ConeSelectedEdges> {
    const directory = await ConeSelectionDirectory.read((keys) => this.#store.readRecords(root, keys), { index, set: 'edge' });
    const members = directory.pages.flatMap((page) => [...page.entries])
      .flatMap((entry) => entry.blocks().map((block) => OrdinalBitmapBlock.empty(index, entry.chunk, block)));
    const blockKeys = members.map((block) => block.key());
    const blocks = await this.#store.readRecords(root, blockKeys);
    const ordinals = members.flatMap((empty) => memberOrdinals(blocks, empty));
    const unique = new Map<string, ConeRecordKey>();
    for (const ordinal of ordinals) {
      const key = OrdinalAddressPage.keyOf(ordinal, this.#addresses);
      unique.set(key.toString(), key);
    }
    const pageKeys = [...unique.values()];
    const pages = await this.#store.readRecords(root, pageKeys);
    const named = [...new Set(ordinals.map((ordinal) => {
      const page = pages.dotPage('edge', ordinal.writerId, this.#addresses.pageIndexOf(ordinal.counter));
      return new OrdinalAddressPage(this.#addresses, page).element(ordinal);
    }))];
    const edgeKeys = named.map((edgeKey) => ConeRecordKey.forEdge(edgeKey));
    const records = await this.#store.readRecords(root, edgeKeys);
    const edges = named.map((edgeKey) => requireEdge(records, edgeKey, index)).filter((edge) => edge.isAlive());
    return new ConeSelectedEdges({ edges, recordKeys: [...directory.keys, ...blockKeys, ...pageKeys, ...edgeKeys] });
  }
}

/** The members of a marked block; a directory that marks a block without members is corrupt. */
function memberOrdinals(blocks: ConeRecordSnapshot, empty: OrdinalBitmapBlock): readonly GraphOrdinal[] {
  const members = blocks.selectionBlock(empty.index, empty.chunk, empty.block);
  if (members === null || members.cardinality === 0) {
    throw new ConeRecordError('Selection directory marks a block whose record has no members', {
      code: 'E_CONE_RECORD_CORRUPT', context: { index: empty.index.toString(), chunk: empty.chunk.toString(), block: empty.block },
    });
  }
  return members.ordinals();
}

/** The record of an edge the index names. The fold took each member from that record, so a store without it is corrupt. */
function requireEdge(records: ConeRecordSnapshot, edgeKey: string, index: SelectionIndex): ConeEdgeRecord {
  const edge = records.storedEdge(edgeKey);
  if (edge === null) {
    throw new ConeRecordError('Selection index names an edge whose record is absent', {
      code: 'E_CONE_RECORD_CORRUPT', context: { index: index.toString(), edgeKey },
    });
  }
  return edge;
}
