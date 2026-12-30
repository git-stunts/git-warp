import { assert, describe, expect, it } from 'vitest';
import LogicalIndexBuildService from '../../../../../src/domain/services/index/LogicalIndexBuildService.ts';
import LogicalIndexReader, { type LogicalIndex } from '../../../../../src/domain/services/index/LogicalIndexReader.ts';
import { fixtureToState, makeFixture } from '../../../../helpers/fixtureDsl.ts';

/** A knows B, C owns B; no node is named 'missing'. */
function knowsAndOwns(): LogicalIndex {
  const state = fixtureToState(makeFixture({
    nodes: ['A', 'B', 'C'],
    edges: [{ from: 'A', to: 'B', label: 'knows' }, { from: 'C', to: 'B', label: 'owns' }],
  }));
  return new LogicalIndexReader().loadFromShards(new LogicalIndexBuildService().buildShards(state).shards).toLogicalIndex();
}

/** Calls getEdges as an untyped caller can, with any direction value. */
function edgesFor(index: LogicalIndex, nodeId: string, direction: string | object | null | undefined, labelIds?: number[]): object {
  return Reflect.apply(index.getEdges, index, [nodeId, direction, labelIds]);
}

describe('LogicalIndex.getEdges direction', () => {
  it('keeps the outbound and inbound results, with and without a label filter', () => {
    const index = knowsAndOwns();
    const owns = index.getLabelRegistry().get('owns');
    assert(owns !== undefined, 'the fixture registers the owns label');

    expect(index.getEdges('A', 'out')).toEqual([{ neighborId: 'B', label: 'knows' }]);
    expect(index.getEdges('A', 'in')).toEqual([]);
    expect(index.getEdges('B', 'in')).toHaveLength(2);
    expect(index.getEdges('B', 'in')).toEqual(expect.arrayContaining([
      { neighborId: 'A', label: 'knows' },
      { neighborId: 'C', label: 'owns' },
    ]));
    expect(index.getEdges('B', 'in', [owns])).toEqual([{ neighborId: 'C', label: 'owns' }]);
    expect(index.getEdges('C', 'out', [owns])).toEqual([{ neighborId: 'B', label: 'owns' }]);
    expect(index.getEdges('missing', 'out')).toEqual([]);
    expect(index.getEdges('missing', 'in')).toEqual([]);
  });

  describe.each(['sideways', 'both', 'fwd', 'rev', 'IN', '', null, undefined])('with %j', (direction) => {
    const refusal = expect.objectContaining({
      name: 'IndexError',
      code: 'E_INDEX_INVALID_DIRECTION',
      context: { direction: String(direction) },
    });

    it.each(['B', 'missing'])('refuses the lookup of node %s', (nodeId) => {
      const index = knowsAndOwns();

      expect(() => edgesFor(index, nodeId, direction)).toThrow(refusal);
      expect(() => edgesFor(index, nodeId, direction, [0])).toThrow(refusal);
    });
  });

  it.each(['B', 'missing'])('refuses an object that has no string form as direction, for node %s', (nodeId) => {
    expect(() => edgesFor(knowsAndOwns(), nodeId, Object.create(null) as object)).toThrow(expect.objectContaining({
      name: 'IndexError', code: 'E_INDEX_INVALID_DIRECTION', context: { direction: 'a value of type object' },
    }));
  });
});
