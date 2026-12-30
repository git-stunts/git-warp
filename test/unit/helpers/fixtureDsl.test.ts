import { describe, it, expect, vi } from 'vitest';
import {
  makeFixture,
  toAdjacencyMaps,
  runCrossProvider,
  fixtureToState,
} from '../../helpers/fixtureDsl.ts';
import MaterializedViewService from '../../../src/domain/services/MaterializedViewService.ts';
import MockIndexStorage from '../../helpers/MockIndexStorage.ts';
import AdjacencyNeighborProvider from '../../../src/domain/services/query/AdjacencyNeighborProvider.ts';

describe('fixtureDsl helpers', () => {
  it('makeFixture throws when props reference unknown nodes', () => {
    expect(() => makeFixture({
      nodes: ['A'],
      edges: [],
      props: [{ nodeId: 'missing', key: 'k', value: 1 }],
    })).toThrow(/Prop target 'missing'.*not in fixture\.nodes/);
  });

  it('makeFixture throws when tombstoned nodes are unknown', () => {
    expect(() => makeFixture({
      nodes: ['A'],
      edges: [],
      tombstones: { nodes: new Set(['missing']) },
    })).toThrow(/Tombstoned node 'missing'.*not in fixture\.nodes/);
  });

  it('makeFixture throws when tombstoned edges are unknown', () => {
    expect(() => makeFixture({
      nodes: ['A', 'B'],
      edges: [{ from: 'A', to: 'B', label: 'x' }],
      tombstones: { edges: new Set(['A\0B\0missing']) },
    })).toThrow(/Tombstoned edge .*not in fixture\.edges/);
  });

  it('toAdjacencyMaps sorts adjacency lists deterministically', () => {
    const fixture = makeFixture({
      nodes: ['A', 'B', 'C'],
      edges: [
        { from: 'A', to: 'C', label: 'z' },
        { from: 'A', to: 'B', label: 'b' },
        { from: 'A', to: 'B', label: 'a' },
      ],
    });

    const { outgoing, incoming } = toAdjacencyMaps(fixture);

    expect(outgoing.get('A')).toEqual([
      { neighborId: 'B', label: 'a' },
      { neighborId: 'B', label: 'b' },
      { neighborId: 'C', label: 'z' },
    ]);
    expect(incoming.get('B')).toEqual([
      { neighborId: 'A', label: 'a' },
      { neighborId: 'A', label: 'b' },
    ]);
  });

  it('runCrossProvider fails when providers diverge on throw-vs-return behavior', async () => {
    const fixture = makeFixture({
      nodes: ['A'],
      edges: [],
    });

    const providers: Array<{ name: string; provider: any }> = [
      {
        name: 'returns',
        provider: {
          async getNeighbors() { return []; },
          async hasNode() { return true; },
          /** @returns {'async-local'} */
          get latencyClass() { return 'async-local'; },
        },
      },
      {
        name: 'throws',
        provider: {
          async getNeighbors() { throw new Error('boom'); },
          async hasNode() { return true; },
          /** @returns {'async-local'} */
          get latencyClass() { return 'async-local'; },
        },
      },
    ];

    await expect(runCrossProvider({
      fixture,
      providers,
      run: (engine) => engine.bfs({ start: 'A' }),
      assert: () => {},
    })).rejects.toThrow(/Provider mismatch/);
  });

  it('fixtureToState honors explicit lamport ticks for prop events', async () => {
    const fixture = makeFixture({
      nodes: ['A'],
      edges: [],
      props: [
        { nodeId: 'A', key: 'status', value: 'newer', lamport: 10 },
        { nodeId: 'A', key: 'status', value: 'older', lamport: 2 },
      ],
    });

    const state = fixtureToState(fixture);
    const service = new MaterializedViewService({ indexStore: new MockIndexStorage() });
    const { propertyReader } = service.build(state);
    const props = await propertyReader.getNodeProps('A');
    expect(props).toEqual({ status: 'newer' });
  });
});

describe('runCrossProvider outcomes', () => {
  const emptyProvider = () => new AdjacencyNeighborProvider({
    outgoing: new Map(),
    incoming: new Map(),
    aliveNodes: new Set(),
  });
  const twoProviders = () => [
    { name: 'first', provider: emptyProvider() },
    { name: 'second', provider: emptyProvider() },
  ];

  it.each([
    { value: null, shown: 'null' },
    { value: false, shown: 'false' },
    { value: 0, shown: '0' },
    { value: undefined, shown: 'undefined' },
    { value: '', shown: '' },
  ])('treats returned and thrown "$shown" as different outcomes', async ({ value }) => {
    const run = vi.fn().mockResolvedValueOnce(value).mockRejectedValueOnce(value);

    await expect(runCrossProvider({ providers: twoProviders(), run, assert: () => {} }))
      .rejects.toThrow(/Provider mismatch: 'first' returned but 'second' threw/);
  });

  it.each([null, false, 0, undefined, ''])('hands matching thrown %j to the assertion', async (value) => {
    const run = vi.fn().mockRejectedValue(value);
    const assert = vi.fn();

    await runCrossProvider({ providers: twoProviders(), run, assert });

    expect(assert.mock.calls).toEqual([[value], [value]]);
  });

  it('names the provider whose falsy throw the assertion rejects', async () => {
    const run = vi.fn().mockRejectedValue(null);
    const assert = () => { throw new Error('not expected'); };

    await expect(runCrossProvider({ providers: twoProviders(), run, assert }))
      .rejects.toThrow("Provider 'first' threw unexpectedly: null");
  });

  it('names the provider whose returned value the assertion rejects', async () => {
    const assert = () => { throw new Error('wrong value'); };

    await expect(runCrossProvider({ providers: twoProviders(), run: vi.fn().mockResolvedValue(1), assert }))
      .rejects.toThrow("Provider 'first' failed assertion: wrong value");
  });

  it('keeps checking matching and differing returned values', async () => {
    const assert = vi.fn();
    await runCrossProvider({ providers: twoProviders(), run: vi.fn().mockResolvedValue([1]), assert });
    expect(assert.mock.calls).toEqual([[[1]], [[1]]]);

    const run = vi.fn().mockResolvedValueOnce([1]).mockResolvedValueOnce([2]);
    await expect(runCrossProvider({ providers: twoProviders(), run, assert: () => {} }))
      .rejects.toThrow(/'first' and 'second' returned different results/);
  });

  it('keeps checking differing failures and names both', async () => {
    const run = vi.fn().mockRejectedValueOnce(0).mockRejectedValueOnce(false);

    await expect(runCrossProvider({ providers: twoProviders(), run, assert: () => {} }))
      .rejects.toThrow("'first' threw number 0 but 'second' threw boolean false");
  });

  it.each([
    { field: 'name', second: new RangeError('same') },
    { field: 'message', second: new TypeError('other') },
  ])('reports two failures that differ only in the $field', async ({ second }) => {
    const run = vi.fn().mockRejectedValueOnce(new TypeError('same')).mockRejectedValueOnce(second);

    await expect(runCrossProvider({ providers: twoProviders(), run, assert: () => {} }))
      .rejects.toThrow(`'first' threw TypeError same but 'second' threw ${second.name} ${second.message}`);
  });

  it('compares the third provider with the first', async () => {
    const providers = [...twoProviders(), { name: 'third', provider: emptyProvider() }];
    const run = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(1).mockResolvedValueOnce(2);

    await expect(runCrossProvider({ providers, run, assert: () => {} }))
      .rejects.toThrow("'first' and 'third' returned different results");
  });

  it('refuses to report equivalence with no providers', async () => {
    const run = vi.fn();

    await expect(runCrossProvider({ providers: [], run, assert: () => {} }))
      .rejects.toThrow('runCrossProvider requires at least one provider');
    expect(run).not.toHaveBeenCalled();
  });
});
