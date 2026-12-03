import type ConeRecordStorePort from '../../../ports/ConeRecordStorePort.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import type GraphOrdinal from '../../retained/GraphOrdinal.ts';
import OrdinalAddressPage from '../../retained/OrdinalAddressPage.ts';
import OrdinalBitmapBlock, { LIVENESS_INDEX } from '../../retained/OrdinalBitmapBlock.ts';
import OrdinalGeometry from '../../retained/OrdinalGeometry.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import type ConeRecordKey from './ConeRecordKey.ts';
import ConeSelectedEdges from './ConeSelectedEdges.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';
import type ConeRoot from './ConeRoot.ts';
import ConeSelectionDirectory from './ConeSelectionDirectory.ts';

/**
 * Reads the live edges of one adjacency or label index under a root (#816
 * S2, D8) with bitmap algebra.
 *
 * It opens the index's directory pages, then each block its masks mark and
 * the liveness block over the same ordinals, and keeps the members both
 * blocks hold. It resolves each kept ordinal through its address page
 * (#815), the dot page that names the edge. The cost follows the index's
 * blocks and the live members, never the graph: no complete state, no scan.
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
    const lives = members.map((empty) => OrdinalBitmapBlock.empty(LIVENESS_INDEX, empty.chunk, empty.block));
    const blockKeys = [...members, ...lives].map((block) => block.key());
    const blocks = await this.#store.readRecords(root, blockKeys);
    const ordinals = members.flatMap((empty) => liveOrdinals(blocks, empty));
    const unique = new Map<string, ConeRecordKey>();
    for (const ordinal of ordinals) {
      const key = OrdinalAddressPage.keyOf(ordinal, this.#addresses);
      unique.set(key.toString(), key);
    }
    const pageKeys = [...unique.values()];
    const pages = await this.#store.readRecords(root, pageKeys);
    const edgeKeys = ordinals.map((ordinal) => {
      const page = pages.dotPage('edge', ordinal.writerId, this.#addresses.pageIndexOf(ordinal.counter));
      return new OrdinalAddressPage(this.#addresses, page).element(ordinal);
    });
    return new ConeSelectedEdges({ edgeKeys, recordKeys: [...directory.keys, ...blockKeys, ...pageKeys] });
  }
}

/**
 * The members of a marked block that the liveness block over the same
 * ordinals also holds. Every member dot has an owner, so that liveness block
 * exists (E1); a store without it is corrupt.
 */
function liveOrdinals(blocks: ConeRecordSnapshot, empty: OrdinalBitmapBlock): readonly GraphOrdinal[] {
  const context = { index: empty.index.toString(), chunk: empty.chunk.toString(), block: empty.block };
  const members = blocks.selectionBlock(empty.index, empty.chunk, empty.block);
  if (members === null || members.cardinality === 0) {
    throw new ConeRecordError('Selection directory marks a block whose record has no members', { code: 'E_CONE_RECORD_CORRUPT', context });
  }
  const live = blocks.selectionBlock(LIVENESS_INDEX, empty.chunk, empty.block);
  if (live === null) {
    throw new ConeRecordError('Selection block has members but no liveness block lies over its ordinals', { code: 'E_CONE_RECORD_CORRUPT', context });
  }
  return members.sharedOrdinals(live);
}
