import { describe, expect, it } from 'vitest';
import TraversalAperture from '../../../../../src/domain/api/TraversalAperture.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeNeighbourhoodCursor from '../../../../../src/domain/services/read/ConeNeighbourhoodCursor.ts';
import ConeTraversalPager from '../../../../../src/domain/services/read/ConeTraversalPager.ts';
import ReadBudgetStop from '../../../../../src/domain/services/read/ReadBudgetStop.ts';
import ReadMeter from '../../../../../src/domain/services/read/ReadMeter.ts';
import TraversalCursor from '../../../../../src/domain/services/read/TraversalCursor.ts';
import TraversalVisits from '../../../../../src/domain/services/read/TraversalVisits.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/** #1052, traversal ruling 1: the walk state of one traversal session, and its bounds. */
async function pager(maxDepth: number): Promise<ConeTraversalPager> {
  const feed = new MemoryConeFeed('graph');
  feed.append('alice', [new NodeAdd('a', new Dot('alice', 1)), new NodeAdd('b', new Dot('alice', 2)), new EdgeAdd({ from: 'a', to: 'b', label: 'links', dot: new Dot('alice', 3) })]);
  const cone = ConeLaneBasis.ofLane({ lane: 'graph', store: new InMemoryConeRecordStore(), feed });
  const basis = await cone.advance();
  if (!(basis instanceof ConeBasis)) {
    throw new TypeError('expected an open basis');
  }
  return new ConeTraversalPager({ cone, basis, aperture: TraversalAperture.of({ origin: 'a', maxDepth }) });
}

describe('ConeTraversalPager', () => {
  it('stops at the start, keeping nothing, when the session has no record left for the origin', async () => {
    const page = (await pager(2)).page(TraversalCursor.START, 10, new ReadMeter(0));

    const step = await page.next();

    expect(step.done).toBe(true);
    expect(step.value).toBeInstanceOf(ReadBudgetStop);
    expect(step.value instanceof ReadBudgetStop ? step.value.resume : null).toBe(TraversalCursor.START);
  });
});

describe('TraversalCursor', () => {
  it('names an expansion position and a position inside that node, or none', () => {
    const within = ConeNeighbourhoodCursor.startOf('in');

    expect(new TraversalCursor({ expanding: 3, within })).toMatchObject({ expanding: 3, within });
    expect(TraversalCursor.START).toMatchObject({ expanding: 0, within: null });
    expect(Object.isFrozen(TraversalCursor.START)).toBe(true);
  });

  it('refuses a negative or fractional position and a within that is not a neighbourhood cursor', () => {
    expect(() => new TraversalCursor({ expanding: -1, within: null })).toThrow(ConeRecordError);
    expect(() => new TraversalCursor({ expanding: 0.5, within: null })).toThrow(ConeRecordError);
    // @ts-expect-error within is a ConeNeighbourhoodCursor or null
    expect(() => new TraversalCursor({ expanding: 0, within: { direction: 'out' } })).toThrow(ConeRecordError);
  });
});

describe('TraversalVisits', () => {
  it('keeps each node once, in order, and knows which nodes are expanded before another', () => {
    const visits = new TraversalVisits();
    visits.add('a', 0);
    visits.add('b', 1);

    expect(visits.size).toBe(2);
    expect(visits.at(1)).toEqual({ node: 'b', depth: 1 });
    expect(visits.at(2)).toBeNull();
    expect(visits.has('a')).toBe(true);
    expect(visits.has('c')).toBe(false);
    expect(visits.expandedBefore('a', 1)).toBe(true);
    expect(visits.expandedBefore('b', 1)).toBe(false);
    expect(visits.expandedBefore('c', 1)).toBe(false);
  });
});
