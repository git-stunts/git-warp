import EdgePostingAddress from '../../retained/EdgePostingAddress.ts';
import EdgePostingChange from '../../retained/EdgePostingChange.ts';
import EdgePostingList from '../../retained/EdgePostingList.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import type ConeEdgeRecord from './ConeEdgeRecord.ts';
import { readPostingNode } from './ConeEdgePostingNodes.ts';
import type { ConeEdgePostingRecord } from './ConeEdgePostingRecord.ts';
import ConeEdgePostingTree from './ConeEdgePostingTree.ts';
import type ConeFoldSession from './ConeFoldSession.ts';
import type ConeRecordOverBound from './ConeRecordOverBound.ts';
import type ConeFoldedElements from './ConeFoldedElements.ts';

type ListChanges = { readonly list: EdgePostingList; readonly changes: EdgePostingChange[] };

/**
 * Keeps the edge posting lists current for one folded patch (#1437).
 *
 * An edge is named by four lists: at its `from` node and at its `to` node,
 * each with its label and with every label. The lists name the edge once its
 * record has an add dot, and mark it live while the record has an add dot
 * that no remove observed. Add dots only grow, and both facts are functions
 * of the edge record, so every fold order gives the same lists.
 *
 * A patch that moves neither fact for an edge reads and writes no posting
 * record for it: a property write, a re-add of a live edge, a remove of a
 * dead one. Otherwise the fold reads and rewrites one path of each of the
 * four lists, from the root to the bucket of the edge.
 */
export default class ConeEdgePostingIndexer {
  /**
   * The posting records to stage for one fold's edges, or the record whose
   * encoding the store's reader would refuse.
   */
  static async index(session: ConeFoldSession, folded: ConeFoldedElements): Promise<readonly ConeEdgePostingRecord[] | ConeRecordOverBound> {
    const tree = new ConeEdgePostingTree((keys) => session.read(keys));
    const records: ConeEdgePostingRecord[] = [];
    for (const { list, changes } of listChanges(folded)) {
      const address = EdgePostingAddress.root(list, session.directory);
      const before = readPostingNode(await session.read([address.key()]), address);
      for (const record of await tree.update(address, before, changes)) {
        const overBound = session.overBound(record);
        if (overBound !== null) {
          return overBound;
        }
        records.push(record);
      }
    }
    return records;
  }
}

/** The changed edges by the list that names them, in a stable order. */
function listChanges({ before, edges }: ConeFoldedElements): ListChanges[] {
  const byList = new Map<string, ListChanges>();
  for (const after of edges) {
    const change = changeOf(before.edge(after.edgeKey), after);
    if (change === null) {
      continue;
    }
    for (const list of EdgePostingList.holding(after.edgeKey)) {
      const group = byList.get(list.identity()) ?? { list, changes: [] };
      group.changes.push(change);
      byList.set(list.identity(), group);
    }
  }
  return [...byList].sort(([left], [right]) => compareStrings(left, right)).map(([, group]) => group);
}

/** What the fold does to the lists of one edge, or null when it moves neither its listing nor its liveness. */
function changeOf(before: ConeEdgeRecord, after: ConeEdgeRecord): EdgePostingChange | null {
  if (after.addDots.size === 0 || !moves(before, after)) {
    return null;
  }
  return new EdgePostingChange({
    edgeKey: after.edgeKey, prior: before.addDots.size > 0 ? 'listed' : 'unlisted', liveness: after.isAlive() ? 'live' : 'dead',
  });
}

/** Whether the fold lists the edge for the first time or flips its liveness. */
function moves(before: ConeEdgeRecord, after: ConeEdgeRecord): boolean {
  return before.addDots.size === 0 || before.isAlive() !== after.isAlive();
}
