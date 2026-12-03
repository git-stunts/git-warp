import type ConeRecordStorePort from '../../../ports/ConeRecordStorePort.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import SelectionIndex from '../../retained/SelectionIndex.ts';
import type { VisibleStateReader } from '../../types/VisibleStateReader.ts';
import { decodeEdgeKey } from '../KeyCodec.ts';
import { createStateReader } from '../state/StateReader.ts';
import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import type ConeNodeRecord from './ConeNodeRecord.ts';
import ConeNeighbourhood from './ConeNeighbourhood.ts';
import ConeRecordKey, { type ConeDirection } from './ConeRecordKey.ts';
import type ConeRecordSnapshot from './ConeRecordSnapshot.ts';
import type ConeRoot from './ConeRoot.ts';
import type ConeSelectedEdges from './ConeSelectedEdges.ts';
import ConeSelectionReader from './ConeSelectionReader.ts';

const DIRECTIONS: readonly ConeDirection[] = ['out', 'in'];

/**
 * Reads cone records under one root.
 *
 * Record reads cost one record each. A neighbourhood read costs the node's
 * record, the adjacency selection reads of both directions (#816 S2), which
 * open the record of every incident edge the indexes name, and the neighbour
 * records that decide endpoint liveness; it is bounded by the edges ever
 * incident to the node, never by the graph. Visibility is
 * computed by the existing state reader over a state holding only those
 * records, so the rules match a full reduction.
 */
export default class ConeReader {
  readonly #store: ConeRecordStorePort;
  readonly #selection: ConeSelectionReader;

  constructor(store: ConeRecordStorePort) {
    this.#store = store;
    this.#selection = new ConeSelectionReader(store);
  }

  /** The records stored at `keys` under `root`, read in one batch. */
  async records(root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    return await this.#store.readRecords(root, keys);
  }

  async node(root: ConeRoot, nodeId: string): Promise<ConeNodeRecord> {
    return (await this.#store.readRecords(root, [ConeRecordKey.forNode(nodeId)])).node(nodeId);
  }

  async edge(root: ConeRoot, edgeKey: string): Promise<ConeEdgeRecord> {
    return (await this.#store.readRecords(root, [ConeRecordKey.forEdge(edgeKey)])).edge(edgeKey);
  }

  /**
   * A state reader that answers questions about `nodeId` and its incident
   * edges exactly as a reader over the full state would. Questions about any
   * other entity are outside its cone.
   */
  async neighbourhood(root: ConeRoot, nodeId: string): Promise<VisibleStateReader> {
    return createStateReader((await this.neighbourhoodRecords(root, nodeId)).state());
  }

  /** The node's record, its live incident edge records and its neighbours' records. */
  async neighbourhoodRecords(root: ConeRoot, nodeId: string): Promise<ConeNeighbourhood> {
    const node = await this.node(root, nodeId);
    const selected: ConeSelectedEdges[] = [];
    for (const direction of DIRECTIONS) {
      const edges = await this.#selection.liveEdges(root, SelectionIndex.adjacency(direction, nodeId));
      requireIncident(edges.edgeKeys, nodeId, direction);
      selected.push(edges);
    }
    // The selection reads opened each named edge's record to decide liveness (#1288); a self-loop is selected in both directions, once here.
    const byKey = new Map(selected.flatMap((read) => read.edges).map((edge) => [edge.edgeKey, edge]));
    const edgeRecords = [...byKey.values()];
    const neighbourIds = [...new Set(edgeRecords.flatMap((edge) => [edge.from, edge.to]))].filter((id) => id !== nodeId);
    const neighbours = await this.#store.readRecords(root, neighbourIds.map((id) => ConeRecordKey.forNode(id)));
    return new ConeNeighbourhood({
      node,
      edges: edgeRecords,
      neighbours: neighbourIds.map((id) => neighbours.node(id)),
      selectionKeys: selected.flatMap((read) => read.recordKeys),
    });
  }
}

/** Refuses an adjacency index that resolves to an edge without `nodeId` at its `direction` end. */
function requireIncident(edgeKeys: readonly string[], nodeId: string, direction: ConeDirection): void {
  for (const edgeKey of edgeKeys) {
    const { from, to } = decodeEdgeKey(edgeKey);
    if ((direction === 'out' ? from : to) !== nodeId) {
      throw new ConeRecordError('Adjacency selection names an edge that is not incident to its node', {
        code: 'E_CONE_RECORD_CORRUPT', context: { nodeId, direction, edgeKey },
      });
    }
  }
}
