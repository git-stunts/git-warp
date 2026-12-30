import type EdgeSelection from '../../api/EdgeSelection.ts';
import OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import { Dot } from '../../crdt/Dot.ts';
import type OrdinalBitmapBlock from '../../retained/OrdinalBitmapBlock.ts';
import SelectionIndex from '../../retained/SelectionIndex.ts';
import { decodeEdgeKey } from '../KeyCodec.ts';
import type ConeEdgeRecord from '../cone/ConeEdgeRecord.ts';
import ConeElementPresence from '../cone/ConeElementPresence.ts';
import ConePluralityReader from '../cone/ConePluralityReader.ts';
import ConeRecordKey, { type ConeSelectionDirectoryAddress } from '../cone/ConeRecordKey.ts';
import type { PageRecordRead } from './ConeDirectoryChunks.ts';
import ReadBudgetExhausted from './ReadBudgetExhausted.ts';
import { valueByteLength } from './ReadingByteSize.ts';
import RecentlyKept from './RecentlyKept.ts';
import SelectionDecision from './SelectionDecision.ts';
import SelectionPlan, { type SelectionDecider } from './SelectionPlan.ts';

type EdgeDecision = SelectionDecision<OpticEdgeReading>;

/**
 * Selects present edges (#816 S4). The label and presence bits of an edge are on its
 * representatives, one add for each writer (#1288). A representative can be a dead add of a
 * living edge, so the walk does not read the `live` index: the edge record decides if the edge
 * is alive. The edge is emitted at its first representative, which every index of it holds.
 *
 * With a label the walk follows the directory of that label, which lists only blocks that have
 * members. Without one it follows the presence directory that the edges share.
 *
 * An edge is present only while both its nodes are alive. The decider reads those first, and
 * does not open the record of an edge that lost a node. The record of a removed edge with the
 * label must be opened, because no index says that an edge was removed.
 */
export default class EdgeSelectionPlan extends SelectionPlan<OpticEdgeReading> {
  readonly directory: ConeSelectionDirectoryAddress;
  readonly indexes: readonly SelectionIndex[];
  readonly cursor = 'Edge selection cursor';
  readonly #label: SelectionIndex | null;
  readonly #presence: readonly SelectionIndex[];

  constructor(selection: EdgeSelection) {
    super();
    this.#label = selection.label === null ? null : SelectionIndex.label(selection.label);
    this.#presence = SelectionPlan.presenceOf(selection);
    this.directory = Object.freeze({ index: this.#label ?? SelectionIndex.content(), set: 'edge' });
    this.indexes = Object.freeze([...(this.#label === null ? [] : [this.#label]), ...this.#presence]);
    Object.freeze(this);
  }

  /** A label has its own directory, so a block that it marks has members. A presence index can have no block at a mark. */
  blockDefect(index: SelectionIndex, block: OrdinalBitmapBlock | null): string | null {
    return index === this.#label && (block?.cardinality ?? 0) === 0 ? 'Selection directory marks a block whose record has no members' : null;
  }

  decider(read: PageRecordRead): SelectionDecider<OpticEdgeReading> {
    const alive = new RecentlyKept<boolean>();
    return async (edgeKeys) => {
      const candidates = edgeKeys.filter((edgeKey) => this.#label?.selects(edgeKey) !== false);
      const nodes = await liveness({ read, alive }, new Set(candidates.flatMap(endpointsOf)));
      if (nodes instanceof ReadBudgetExhausted) {
        return nodes;
      }
      const possible = new Set(candidates.filter((edgeKey) => endpointsOf(edgeKey).every((nodeId) => nodes.get(nodeId) === true)));
      const records = await read([...possible].map((edgeKey) => ConeRecordKey.forEdge(edgeKey)));
      if (records instanceof ReadBudgetExhausted) {
        return records;
      }
      return [
        ...[...possible].flatMap((edgeKey) => records.storedEdge(edgeKey) ?? []).map((record) => this.#decision(record)),
        ...edgeKeys.filter((edgeKey) => !possible.has(edgeKey)).map((edgeKey) => this.#unread(edgeKey)),
      ];
    };
  }

  bytes(id: string): number {
    const { from, to, label } = decodeEdgeKey(id);
    return valueByteLength({ from, to, label, present: true });
  }

  #decision(record: ConeEdgeRecord): EdgeDecision {
    const presence = ConeElementPresence.of(record);
    const carriers = new Set(presence.carriers.map((dot) => Dot.encode(dot)));
    const shown = this.indexes.filter((index) => index === this.#label || presence.shows(index));
    return new SelectionDecision({
      id: record.edgeKey, adds: presence.addDots.length,
      carriers: new Map(shown.map((index) => [index.toString(), carriers])),
      emission: record.isAlive() && shown.length === this.indexes.length ? { places: presence.carriers, reading: () => readingOf(record) } : null,
    });
  }

  /**
   * An edge that is not selected, decided without its record. One with another label shares an
   * add with a member (#1022): it has no bit in the label index, but it can have the key and
   * content bits at that add. For one that lost a node, nothing says which bits it has.
   */
  #unread(edgeKey: string): EdgeDecision {
    const unchecked = this.#label?.selects(edgeKey) === false ? this.#presence : this.indexes;
    return new SelectionDecision({ id: edgeKey, adds: 1, carriers: new Map(unchecked.map((index) => [index.toString(), null])), emission: null });
  }
}

/** Whether each node of `named` is alive. It reads only the records of nodes that the page does not keep. */
async function liveness(page: { readonly read: PageRecordRead; readonly alive: RecentlyKept<boolean> }, named: ReadonlySet<string>): Promise<ReadonlyMap<string, boolean> | ReadBudgetExhausted> {
  const known = new Map([...named].map((nodeId) => [nodeId, page.alive.recall(nodeId)] as const));
  const unread = [...named].filter((nodeId) => known.get(nodeId) === null);
  const records = await page.read(unread.map((nodeId) => ConeRecordKey.forNode(nodeId)));
  if (records instanceof ReadBudgetExhausted) {
    return records;
  }
  for (const nodeId of unread) {
    const alive = records.node(nodeId).isAlive();
    page.alive.keep(nodeId, alive, 1);
    known.set(nodeId, alive);
  }
  return new Map([...known].map(([nodeId, alive]) => [nodeId, alive === true]));
}

function endpointsOf(edgeKey: string): readonly string[] {
  const { from, to } = decodeEdgeKey(edgeKey);
  return [from, to];
}

/** The reading that the edge question gives for a present edge. */
function readingOf(record: ConeEdgeRecord): OpticEdgeReading {
  const { from, to, label } = record;
  const lifecycle = ConePluralityReader.edge(record);
  return new OpticEdgeReading({ from, to, label, present: true, plurality: lifecycle === null ? [] : [lifecycle] });
}
