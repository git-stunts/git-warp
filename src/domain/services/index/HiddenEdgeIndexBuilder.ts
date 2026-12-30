import { HIDDEN_EDGE_LIMIT, HiddenEdgeRecord, type HiddenEdgeEnd } from '../../artifacts/HiddenEdgeRecord.ts';
import { HiddenEdgeShard } from '../../artifacts/HiddenEdgeShard.ts';
import computeShardKey from '../../utils/shardKey.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import { decodeEdgeKey } from '../KeyCodec.ts';
import type WarpState from '../state/WarpState.ts';

type Ends = { readonly out: HiddenEdgeEnd[]; readonly in: HiddenEdgeEnd[] };

/**
 * Builds the hidden edge shards of a checkpoint index root (#1663): each live
 * edge with an absent endpoint, under each endpoint that is absent. A state
 * without such an edge has no shard.
 */
export default class HiddenEdgeIndexBuilder {
  readonly shards: readonly HiddenEdgeShard[];

  private constructor(shards: readonly HiddenEdgeShard[]) {
    this.shards = Object.freeze([...shards]);
    Object.freeze(this);
  }

  static fromState(state: WarpState): HiddenEdgeIndexBuilder {
    const byNode = new Map<string, Ends>();
    for (const key of state.edgeAlive.elements()) {
      const { from, to, label } = decodeEdgeKey(key);
      if (!state.nodeAlive.contains(from)) { endsOf(byNode, from).out.push([to, label]); }
      if (!state.nodeAlive.contains(to)) { endsOf(byNode, to).in.push([from, label]); }
    }
    return new HiddenEdgeIndexBuilder(shardsOf([...byNode].map(([nodeId, ends]) => recordOf(nodeId, ends))));
  }
}

function endsOf(byNode: Map<string, Ends>, nodeId: string): Ends {
  const ends = byNode.get(nodeId) ?? { out: [], in: [] };
  byNode.set(nodeId, ends);
  return ends;
}

function recordOf(nodeId: string, ends: Ends): HiddenEdgeRecord {
  return new HiddenEdgeRecord({
    nodeId,
    edges: ends.out.length + ends.in.length > HIDDEN_EDGE_LIMIT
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
