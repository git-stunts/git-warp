import type NodeSelection from '../../api/NodeSelection.ts';
import OpticReading from '../../api/OpticReading.ts';
import { Dot } from '../../crdt/Dot.ts';
import { LIVENESS_INDEX, type default as OrdinalBitmapBlock } from '../../retained/OrdinalBitmapBlock.ts';
import SelectionIndex from '../../retained/SelectionIndex.ts';
import ConeElementPresence from '../cone/ConeElementPresence.ts';
import type ConeNodeRecord from '../cone/ConeNodeRecord.ts';
import ConePluralityReader from '../cone/ConePluralityReader.ts';
import ConeRecordKey, { type ConeSelectionDirectoryAddress } from '../cone/ConeRecordKey.ts';
import type { PageRecordRead } from './ConeDirectoryChunks.ts';
import ReadBudgetExhausted from './ReadBudgetExhausted.ts';
import { valueByteLength } from './ReadingByteSize.ts';
import SelectionDecision from './SelectionDecision.ts';
import SelectionPlan, { type SelectionDecider } from './SelectionPlan.ts';

/**
 * Selects live nodes (#816 S4). The presence bits of a node are on all its adds, so the walk
 * intersects them with the `live` index, and the node is emitted at its first live add. Each
 * presence member is an add with an owner, so a `live` block must be there too.
 */
export default class NodeSelectionPlan extends SelectionPlan<OpticReading> {
  /** The presence indexes of an OR-Set share one directory, so any of them names it. */
  readonly directory: ConeSelectionDirectoryAddress = Object.freeze({ index: SelectionIndex.content(), set: 'node' });
  readonly indexes: readonly SelectionIndex[];
  readonly cursor = 'Node selection cursor';
  readonly #presence: readonly SelectionIndex[];

  constructor(selection: NodeSelection) {
    super();
    this.#presence = SelectionPlan.presenceOf(selection);
    this.indexes = Object.freeze([...this.#presence, LIVENESS_INDEX]);
    Object.freeze(this);
  }

  /** The shared directory marks a position for any property key, so a presence index can have no block there. */
  blockDefect(index: SelectionIndex, block: OrdinalBitmapBlock | null): string | null {
    return block === null && index.equals(LIVENESS_INDEX) ? 'Presence block has members at a position without a liveness block' : null;
  }

  decider(read: PageRecordRead): SelectionDecider<OpticReading> {
    return async (ids) => {
      const records = await read(ids.map((id) => ConeRecordKey.forNode(id)));
      return records instanceof ReadBudgetExhausted ? records : ids.flatMap((id) => records.storedNode(id) ?? []).map((record) => this.#decision(record));
    };
  }

  bytes(id: string): number {
    return valueByteLength({ subject: id, present: true });
  }

  #decision(record: ConeNodeRecord): SelectionDecision<OpticReading> {
    const presence = ConeElementPresence.of(record);
    const added = new Set(presence.carriers.map((dot) => Dot.encode(dot)));
    const live = record.liveDots();
    const shown = this.#presence.filter((index) => presence.shows(index));
    return new SelectionDecision({
      id: record.nodeId, adds: added.size,
      carriers: new Map([...shown.map((index) => [index.toString(), added] as const), [LIVENESS_INDEX.toString(), live]]),
      emission: shown.length === this.#presence.length ? { places: [...live].map((dot) => Dot.decode(dot)), reading: () => readingOf(record) } : null,
    });
  }
}

/** The reading that the node question gives for a live node. */
function readingOf(record: ConeNodeRecord): OpticReading {
  const lifecycle = ConePluralityReader.node(record);
  return new OpticReading({ subject: record.nodeId, key: null, present: true, value: null, plurality: lifecycle === null ? [] : [lifecycle] });
}
