import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import ConeBasis from '../../../../src/domain/services/cone/ConeBasis.ts';
import ConeLaneBasis from '../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeWriteBasis from '../../../../src/domain/services/cone/ConeWriteBasis.ts';
import ConeWriteTargets from '../../../../src/domain/services/cone/ConeWriteTargets.ts';
import { encodeEdgeKey } from '../../../../src/domain/services/KeyCodec.ts';
import InWriteAddDots from '../../../../src/domain/services/InWriteAddDots.ts';
import PatchBuilderRemovalRuntime from '../../../../src/domain/services/PatchBuilderRemovalRuntime.ts';
import SharedDotRemovalGuard from '../../../../src/domain/services/SharedDotRemovalGuard.ts';
import EdgeAdd from '../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import type { PatchOp } from '../../../../src/domain/types/ops/unions.ts';
import nullLogger from '../../../../src/domain/utils/nullLogger.ts';
import InMemoryConeRecordStore from '../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../helpers/MemoryConeFeed.ts';

const LANE = 'events';
const EDGE = Object.freeze({ from: 'a', to: 'b', label: 'rel' });

/** A cone write basis over one lane where two writers added the same edge. */
async function coneBasis(): Promise<ConeWriteBasis> {
  const store = new InMemoryConeRecordStore();
  const feed = new MemoryConeFeed(LANE);
  feed.append('w1', [new NodeAdd('a', new Dot('w1', 1)), new NodeAdd('b', new Dot('w1', 2)), new EdgeAdd({ ...EDGE, dot: new Dot('w1', 3) })]);
  feed.append('w2', [new EdgeAdd({ ...EDGE, dot: new Dot('w2', 1) })]);
  const cone = ConeLaneBasis.ofLane({ store, feed, lane: LANE });
  const basis = await cone.advance();
  if (!(basis instanceof ConeBasis)) { throw new Error('expected a basis'); }
  const targets = new ConeWriteTargets({ nodes: [], edges: [EDGE] });
  return await ConeWriteBasis.capture({ reader: cone.reader, basis, targets, policy: 'warn' });
}

describe('PatchBuilderRemovalRuntime (#819)', () => {
  it('observes the dots of an edge removal from a cone write basis and from adds in the same write, without a snapshot', async () => {
    const basis = await coneBasis();
    const ops: PatchOp[] = [];
    const edgeAddDots = new InWriteAddDots();
    edgeAddDots.record(encodeEdgeKey(EDGE.from, EDGE.to, EDGE.label), new Dot('me', 4));
    const runtime = new PatchBuilderRemovalRuntime({
      getSnapshotState: () => null, getWriteBasis: () => basis, deletePolicy: 'warn', logger: nullLogger,
      removalGuard: SharedDotRemovalGuard.NONE, nodeAddDots: new InWriteAddDots(), edgeAddDots,
      nodesRemoved: new Set(), edgesRemoved: new Set(), observedOperands: new Set(), ops, guardOwnership: () => undefined,
    });
    runtime.removeEdge(EDGE.from, EDGE.to, EDGE.label);
    const [op] = ops;
    expect(op).toBeInstanceOf(EdgeRemove);
    expect(op instanceof EdgeRemove ? [...op.observedDots] : []).toEqual(['w1:3', 'w2:1', 'me:4']);
  });
});
