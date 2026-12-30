import { HIDDEN_EDGE_LIMIT, HiddenEdgeRecord, type HiddenEdgeEnd } from '../../artifacts/HiddenEdgeRecord.ts';
import { HiddenEdgeShard } from '../../artifacts/HiddenEdgeShard.ts';
import computeShardKey from '../../utils/shardKey.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import { decodeEdgeKey } from '../KeyCodec.ts';
import type WarpState from '../state/WarpState.ts';

type Ends = { readonly out: HiddenEdgeEnd[]; readonly in: HiddenEdgeEnd[] };

/**
 * Builds the hidden edge shards of a checkpoint index root (#1663): each live
 * edge with an absent endpoint, under each endpoint that is absent. The record
 * of a node over the limit lists no edge, so each of its edges is also listed
 * under the other endpoint when that one is live (#1682). A state without a
 * hidden edge has no shard.
 */
export default class HiddenEdgeIndexBuilder {
  readonly shards: readonly HiddenEdgeShard[];

  private constructor(shards: readonly HiddenEdgeShard[]) {
    this.shards = Object.freeze([...shards]);
    Object.freeze(this);
  }

  static fromState(state: WarpState, limit: number = HIDDEN_EDGE_LIMIT): HiddenEdgeIndexBuilder {
    const byNode = new Map<string, Ends>();
    for (const key of state.edgeAlive.elements()) {
      const { from, to, label } = decodeEdgeKey(key);
      if (!state.nodeAlive.contains(from)) { endsOf(byNode, from).out.push([to, label]); }
      if (!state.nodeAlive.contains(to)) { endsOf(byNode, to).in.push([from, label]); }
    }
    listUnderLiveEnds(byNode, limit, state);
    return new HiddenEdgeIndexBuilder(shardsOf([...byNode].map(([nodeId, ends]) => recordOf(nodeId, ends, limit))));
  }
}

function isOver({ out, in: incoming }: Ends, limit: number): boolean {
  return out.length + incoming.length > limit;
}

/** Lists the edges of each node over the limit under their other endpoints. An absent endpoint lists them already. */
function listUnderLiveEnds(byNode: Map<string, Ends>, limit: number, state: WarpState): void {
  for (const [nodeId, ends] of [...byNode].filter(([, listed]) => isOver(listed, limit))) {
    for (const [to, label] of ends.out.filter(([end]) => state.nodeAlive.contains(end))) {
      endsOf(byNode, to).in.push([nodeId, label]);
    }
    for (const [from, label] of ends.in.filter(([end]) => state.nodeAlive.contains(end))) {
      endsOf(byNode, from).out.push([nodeId, label]);
    }
  }
}

function endsOf(byNode: Map<string, Ends>, nodeId: string): Ends {
  const ends = byNode.get(nodeId) ?? { out: [], in: [] };
  byNode.set(nodeId, ends);
  return ends;
}

function recordOf(nodeId: string, ends: Ends, limit: number): HiddenEdgeRecord {
  return new HiddenEdgeRecord({
    nodeId,
    edges: isOver(ends, limit)
      ? null
      : { out: ends.out.sort(compareEnds), in: ends.in.sort(compareEnds) },
  });
}

function compareEnds(left: HiddenEdgeEnd, right: HiddenEdgeEnd): number {
  return compareStrings(left.join('\0'), right.join('\0'));
}

function shardsOf(records: readonly HiddenEdgeRecord[]): readonly HiddenEdgeShard[] {
  const byShard = new Map<string, HiddenEdgeRecord[]>();
  for (const record of [...records].sort((left, right) => compareStrings(left.nodeId, right.nodeId))) {
    const shardKey = computeShardKey(record.nodeId);
    const shardRecords = byShard.get(shardKey) ?? [];
    shardRecords.push(record);
    byShard.set(shardKey, shardRecords);
  }
  return [...byShard].sort(([left], [right]) => compareStrings(left, right))
    .map(([shardKey, shardRecords]) => new HiddenEdgeShard({ shardKey, records: shardRecords }));
}
