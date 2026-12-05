import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeAdjacencyMembers from '../../../../../src/domain/services/read/ConeAdjacencyMembers.ts';
import ConeNeighbourhoodCursor from '../../../../../src/domain/services/read/ConeNeighbourhoodCursor.ts';
import ReadMeter from '../../../../../src/domain/services/read/ReadMeter.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/** `h -> a`, added by alice, whose edge chunk lands in the root bucket. */
async function walker(): Promise<ConeAdjacencyMembers> {
  const feed = new MemoryConeFeed('graph');
  feed.append('alice', [new NodeAdd('h', new Dot('alice', 1)), new NodeAdd('a', new Dot('alice', 2)), new EdgeAdd({ from: 'h', to: 'a', label: 'links', dot: new Dot('alice', 3) })]);
  const cone = ConeLaneBasis.ofLane({ lane: 'graph', store: new InMemoryConeRecordStore(), feed });
  const basis = await cone.advance();
  if (!(basis instanceof ConeBasis)) {
    throw new RangeError('the fixture folds without an obstruction');
  }
  return new ConeAdjacencyMembers({ cone, basis, index: SelectionIndex.adjacency('out', 'h'), meter: new ReadMeter(1_000), addresses: new Map() });
}

const MEMBER = GraphOrdinal.fromDot('edge', new Dot('alice', 3));

describe('ConeAdjacencyMembers over a selection directory (#1347)', () => {
  it('resumes at the named bucket and fails closed on a mismatched path', async () => {
    const root = await (await walker()).from(new ConeNeighbourhoodCursor({ direction: 'out', path: '', member: MEMBER, owner: 0 })).next();
    expect(root.done !== true && root.value.ordinal.equals(MEMBER) ? root.value.path : null).toBe('');

    const other = (await walker()).from(new ConeNeighbourhoodCursor({ direction: 'out', path: '1', member: MEMBER, owner: 0 }));
    await expect(other.next()).rejects.toMatchObject({ code: 'E_CONE_RECORD_CORRUPT', context: { path: '' } });
  });
});
