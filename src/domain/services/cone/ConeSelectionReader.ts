import type ConeRecordStorePort from '../../../ports/ConeRecordStorePort.ts';
import OrdinalAddressPage from '../../retained/OrdinalAddressPage.ts';
import OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import OrdinalGeometry from '../../retained/OrdinalGeometry.ts';
import SelectionDirectoryLayout from '../../retained/SelectionDirectoryLayout.ts';
import type SelectionIndex from '../../retained/SelectionIndex.ts';
import ConeRecordKey from './ConeRecordKey.ts';
import ConeSelectedEdges from './ConeSelectedEdges.ts';
import type ConeRoot from './ConeRoot.ts';
import ConeSelectionDirectory from './ConeSelectionDirectory.ts';
import ConeSelectionMembership from './ConeSelectionMembership.ts';

/**
 * Reads the live edges of one adjacency or label index under a root (#816
 * S2, D8, #1288).
 *
 * It opens the index's directory (#1347), then
 * each block its masks mark. Each
 * member is an edge's representative (the least add-dot of a writer that
 * added it), which may be dead while the edge lives through a later add, so
 * it resolves each member through its address page (#815) to the edges that
 * dot tagged, keeps the edges the index subject makes incident, and opens
 * their records, which decide liveness. A legacy dot that tagged two edges
 * (#1022) resolves to both. The cost follows the index's blocks and the
 * edges it names, never the graph: no complete state, no scan.
 *
 * Every refusal is `E_CONE_RECORD_CORRUPT`: a marked block without members,
 * a member no add tagged, a member whose edges the subject does not make
 * incident (checked before liveness), and a named edge without a record.
 */
export default class ConeSelectionReader {
  readonly #store: ConeRecordStorePort;
  readonly #directory: SelectionDirectoryLayout;
  readonly #addresses = OrdinalGeometry.dotPages();

  constructor(store: ConeRecordStorePort, directory = SelectionDirectoryLayout.CURRENT) {
    this.#store = store;
    this.#directory = directory;
  }

  /** The live edges `index` holds under `root`. */
  async liveEdges(root: ConeRoot, index: SelectionIndex): Promise<ConeSelectedEdges> {
    const directory = await ConeSelectionDirectory.read((keys) => this.#store.readRecords(root, keys), { index, set: 'edge' }, this.#directory);
    const members = directory.entries
      .flatMap((entry) => entry.blocks().map((block) => OrdinalBitmapBlock.empty(index, entry.chunk, block)));
    const blockKeys = members.map((block) => block.key());
    const blocks = await this.#store.readRecords(root, blockKeys);
    const ordinals = members.flatMap((empty) => ConeSelectionMembership.members(blocks, empty));
    const unique = new Map<string, ConeRecordKey>();
    for (const ordinal of ordinals) {
      const key = OrdinalAddressPage.keyOf(ordinal, this.#addresses);
      unique.set(key.toString(), key);
    }
    const pageKeys = [...unique.values()];
    const pages = await this.#store.readRecords(root, pageKeys);
    const named = [...new Set(ordinals.flatMap((ordinal) => {
      const page = pages.dotPage('edge', ordinal.writerId, this.#addresses.pageIndexOf(ordinal.counter));
      return ConeSelectionMembership.incidentOwners(new OrdinalAddressPage(this.#addresses, page), ordinal, index);
    }))];
    const edgeKeys = named.map((edgeKey) => ConeRecordKey.forEdge(edgeKey));
    const records = await this.#store.readRecords(root, edgeKeys);
    const edges = named.map((edgeKey) => ConeSelectionMembership.requireEdge(records, edgeKey, index)).filter((edge) => edge.isAlive());
    return new ConeSelectedEdges({ edges, recordKeys: [...directory.keys, ...blockKeys, ...pageKeys, ...edgeKeys] });
  }
}

