/**
 * #1663: the checkpoint can hold a live edge whose endpoint is absent there.
 * The index does not list such an edge. When the tail adds the endpoint, the
 * full state shows the edge, so a bounded read of either end must refuse.
 * The checkpoint lists its hidden edges by their absent endpoint, which keeps
 * the refusal to the nodes and the scope that such an edge joins.
 *
 * Oracle: a JoinReducer replay of all the operations.
 */
import { describe, expect, it } from 'vitest';
import { Dot, encodeDot } from '../../../../../src/domain/crdt/Dot.ts';
import { hiddenEdgeShardPath } from '../../../../../src/domain/services/index/HiddenEdgeShardReader.ts';
import computeShardKey from '../../../../../src/domain/utils/shardKey.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import {
  edgesOf, replay, stepsOf, tailNeighborhood, tailNeighborhoodError, tailNeighborhoodPage, tailWalk, type HarnessPatch,
} from '../../../../helpers/CheckpointTailLifecycleHarness.ts';

const REFUSED = { kind: 'refused', reason: 'tail-neighborhood-needs-adjacency-witnesses' };
const UNKNOWN = { kind: 'refused', reason: 'tail-node-add-needs-checkpoint-lifecycle-witnesses' };
const patch = (lamport: number, ...ops: HarnessPatch['ops']): HarnessPatch =>
  ({ writer: 'A', lamport, sha: `aaaa${String(lamport).padStart(4, '0')}`, ops });
const add = (node: string, counter: number): NodeAdd => new NodeAdd(node, Dot.create('A', counter));
const remove = (node: string, counter: number): NodeRemove => new NodeRemove(node, [encodeDot(Dot.create('A', counter))]);
const edge = (from: string, to: string, counter: number): EdgeAdd =>
  new EdgeAdd({ from, to, label: 'rel', dot: Dot.create('A', counter) });

/** n -> gone, whose end is removed; early -> n, whose start never came; n -> m and m -> other are visible. */
const CHECKPOINT = [
  patch(1, add('n', 1), add('m', 2), add('gone', 3), add('other', 4)),
  patch(2, edge('n', 'gone', 5), edge('early', 'n', 6), edge('n', 'm', 7), edge('m', 'other', 8)),
  patch(3, remove('gone', 3)),
];
const ADD_GONE = [patch(4, add('gone', 9))];
const ADD_EARLY = [patch(4, add('early', 9))];
const edges = (...list: string[]) => ({ kind: 'edges', edges: list });

describe('a tail that adds the absent endpoint of a hidden edge (#1663)', () => {
  it('refuses the reads that would miss the edge, from both of its ends', async () => {
    const full = replay(stepsOf([...CHECKPOINT, ...ADD_GONE]));
    expect([edgesOf(full, 'n', 'out'), edgesOf(full, 'gone', 'in')]).toEqual([['out n gone rel', 'out n m rel'], ['in gone n rel']]);
    const scenario = { checkpoint: CHECKPOINT, tail: ADD_GONE };

    expect(await tailNeighborhood(scenario, 'out')).toEqual(REFUSED);
    expect(await tailNeighborhood(scenario, 'both')).toEqual(REFUSED);
    expect(await tailNeighborhood(scenario, 'in', { node: 'gone' })).toEqual(REFUSED);
    expect(await tailWalk(scenario)).toEqual(REFUSED);
    expect(await tailNeighborhood({ checkpoint: CHECKPOINT, tail: ADD_EARLY }, 'in')).toEqual(REFUSED);
    expect(await tailNeighborhood({ checkpoint: CHECKPOINT, tail: ADD_EARLY }, 'out', { node: 'early' })).toEqual(REFUSED);
  });

  it('answers the reads that the hidden edge does not join', async () => {
    const scenario = { checkpoint: CHECKPOINT, tail: ADD_GONE };

    expect(await tailNeighborhood(scenario, 'in')).toEqual(edges());
    expect(await tailNeighborhood(scenario, 'out', { node: 'gone' })).toEqual(edges());
    expect(await tailNeighborhood(scenario, 'both', { node: 'm' })).toEqual(edges('in m n rel', 'out m other rel'));
    expect(await tailNeighborhood({ checkpoint: CHECKPOINT, tail: [patch(4, add('new', 9))] }, 'both')).toEqual(edges('out n m rel'));
    expect(await tailNeighborhood({ checkpoint: CHECKPOINT, tail: [patch(4, add('gone', 9)), patch(5, remove('gone', 9))] }, 'out'))
      .toEqual(edges('out n m rel'));
  });

  it('answers for an absent node that the tail does not add', async () => {
    const checkpoint = [...CHECKPOINT, patch(4, edge('absent', 'gone', 9))];

    expect(await tailNeighborhood({ checkpoint, tail: [patch(5, add('gone', 10))] }, 'out', { node: 'absent' })).toEqual(edges());
  });

  describe('when the added node has more hidden edges than a record lists (#1682)', () => {
    // hub -> far0..far3 and n -> hub, with the hub absent. The limit is 4.
    const over = [...CHECKPOINT.slice(0, 2), patch(3, ...[0, 1, 2, 3].map((index) => add(`far${String(index)}`, index + 20))),
      patch(4, ...[0, 1, 2, 3].map((index) => edge('hub', `far${String(index)}`, index + 30)), edge('n', 'hub', 40), edge('hub', 'gone2', 41))];
    const scenario = { checkpoint: over, tail: [patch(5, add('hub', 9))] };
    const options = { hiddenEdgeLimit: 4 };

    it('answers the nodes and the scopes that no edge joins to it', async () => {
      expect(await tailNeighborhood(scenario, 'both', { ...options, node: 'm' })).toEqual(edges('in m n rel', 'out m other rel'));
      expect(await tailNeighborhood(scenario, 'in', options)).toEqual(edges());
      expect(await tailNeighborhood(scenario, 'out', { ...options, node: 'far0' })).toEqual(edges());
      expect(await tailNeighborhood(scenario, 'in', { ...options, node: 'gone2' })).toEqual(edges());
      expect(await tailNeighborhood({ ...scenario, tail: [patch(5, add('new', 9))] }, 'out', options)).toEqual(edges('out n gone rel', 'out n m rel'));
    });

    it('refuses the node itself and each neighbor, and names the node, the limit and the command', async () => {
      expect(await tailNeighborhood(scenario, 'out', options)).toEqual(REFUSED);
      expect(await tailNeighborhood(scenario, 'in', { ...options, node: 'far3' })).toEqual(REFUSED);
      expect(await tailNeighborhood(scenario, 'both', { ...options, node: 'hub' })).toEqual(REFUSED);
      expect(await tailWalk(scenario, options)).toEqual(REFUSED);
      for (const node of ['n', 'far3', 'hub']) {
        const message = await tailNeighborhoodError(scenario, { ...options, node });
        expect(message).toContain('node "hub", which has more hidden edges at the checkpoint than the limit of 4');
        expect(message).toMatch(/run `git warp repair --lane \S+ --action materialization`/u);
      }
    });

    it('answers the neighbor of another node over the limit that stays absent', async () => {
      const hub2 = patch(5, ...[0, 1, 2, 3, 4].map((index) => edge('hub2', index === 0 ? 'm' : `far${String(index - 1)}`, index + 70)));
      const both = { checkpoint: [...over, hub2], tail: [patch(6, add('hub', 9))] };

      expect(await tailNeighborhood(both, 'both', { ...options, node: 'm' })).toEqual(edges('in m n rel', 'out m other rel'));
      expect(await tailNeighborhood(both, 'both', { ...options, node: 'far0' })).toEqual(REFUSED);
    });

    it('answers and names the added node when no record is over the limit', async () => {
      expect(await tailNeighborhood(scenario, 'both', { hiddenEdgeLimit: 6, node: 'm' })).toEqual(edges('in m n rel', 'out m other rel'));
      expect(await tailNeighborhoodError(scenario, { hiddenEdgeLimit: 6 })).toContain('node "hub", which shows an edge that the checkpoint hides');
    });

    it('refuses a live node that is itself over the limit only when the tail adds another such node', async () => {
      // `n` joins two absent hubs with five edges, so its own record is over the limit too.
      const labels = ['a', 'b', 'c'].map((label, index) => new EdgeAdd({ from: 'n', to: 'hub', label, dot: Dot.create('A', index + 50) }));
      const both = { ...scenario, checkpoint: [...over, patch(5, ...labels, new EdgeAdd({ from: 'n', to: 'hub', label: 'd', dot: Dot.create('A', 60) }))], tail: [patch(6, add('hub', 9))] };

      expect(await tailNeighborhood(both, 'in', options)).toEqual(REFUSED);
      expect(await tailNeighborhood({ ...both, tail: [patch(6, add('gone2', 9))] }, 'in', options)).toEqual(edges());
    });

    it('answers a live neighbor that the tail adds again while the node over the limit stays absent', async () => {
      const again = { checkpoint: over, tail: [patch(5, add('far0', 9))] };
      expect(edgesOf(replay(stepsOf([...over, ...again.tail])), 'far0', 'both')).toEqual([]);
      for (const direction of ['in', 'out', 'both'] as const) {
        expect(await tailNeighborhood(again, direction, { ...options, node: 'far0' })).toEqual(edges());
      }
      const page = await tailNeighborhoodPage(again, { ...options, node: 'far0', direction: 'both' });
      expect(page.readIdentity.checkpointIndexShards.map(({ path }) => path)).toContain(`meta_${computeShardKey('far0')}.cbor`);

      const withHub = { checkpoint: over, tail: [...again.tail, patch(6, add('hub', 10))] };
      expect(await tailNeighborhoodError(withHub, { ...options, node: 'far0' })).toContain('node "hub", which has more hidden edges');
      expect(await tailNeighborhoodError(withHub, { ...options, node: 'hub' })).toContain('node "hub", which has more hidden edges');
      expect(await tailNeighborhood(withHub, 'in', { ...options, node: 'gone2' })).toEqual(edges());
      const withGone = { checkpoint: over, tail: [patch(5, add('gone2', 9)), patch(6, add('hub', 10))] };
      expect(await tailNeighborhoodError(withGone, { ...options, node: 'hub' })).toContain('node "hub", which has more hidden edges');
    });

    it('answers a live node over the limit when the tail adds it, or another live one, again', async () => {
      // `n` and `m` are live, and each joins only absent hubs, with five edges.
      const joins = ['n', 'm'].flatMap((from, node) => ['a', 'b', 'c', 'd', 'e'].map((label, index) =>
        new EdgeAdd({ from, to: `hub${String(index)}`, label, dot: Dot.create('A', 100 + node * 10 + index) })));
      const more = ['w', 'x', 'y', 'z'].flatMap((label, row) => [0, 1, 2, 3, 4].map((index) =>
        new EdgeAdd({ from: `hub${String(index)}`, to: `far${String(row)}`, label, dot: Dot.create('A', 200 + row * 10 + index) })));
      const checkpoint = [...over, patch(5, ...joins, ...more)];

      for (const added of ['n', 'm']) {
        expect(await tailNeighborhood({ checkpoint, tail: [patch(6, add(added, 9))] }, 'in', { ...options, node: 'm' })).toEqual(edges('in m n rel'));
      }
      // The answer for `m` depends on `n`, which is live at the checkpoint.
      const page = await tailNeighborhoodPage({ checkpoint, tail: [patch(6, add('n', 9))] }, { ...options, node: 'm', direction: 'out' });
      expect(page.readIdentity.checkpointIndexShards.map(({ path }) => path)).toContain(`meta_${computeShardKey('n')}.cbor`);
    });

    it('does not read a receipt without the limit as complete', async () => {
      for (const node of ['n', 'm']) {
        expect(await tailNeighborhood(scenario, 'both', { ...options, node, damage: 'receipt-without-hidden-edge-limit' })).toEqual(UNKNOWN);
      }
      // `gone2` is absent and the tail does not add it, so it has no visible edge.
      expect(await tailNeighborhood(scenario, 'both', { ...options, node: 'gone2', damage: 'receipt-without-hidden-edge-limit' })).toEqual(edges());
      const quiet = await tailNeighborhood({ ...scenario, tail: [] }, 'both', { ...options, node: 'm', damage: 'receipt-without-hidden-edge-limit' });
      expect(quiet).toEqual(edges('in m n rel', 'out m other rel'));
      expect(await tailNeighborhoodError(scenario, { ...options, damage: 'receipt-without-hidden-edge-limit' }))
        .toContain('the checkpoint does not know its hidden edges');
    });

    it('lists the shard of the node that is read in the read identity, only when the added node is over the limit', async () => {
      const paths = async (added: string) => (await tailNeighborhoodPage({ ...scenario, tail: [patch(5, add(added, 9))] }, { ...options, node: 'far0', direction: 'out' }))
        .readIdentity.checkpointIndexShards.map(({ path }) => path);
      expect(await paths('hub')).toEqual(expect.arrayContaining([hiddenEdgeShardPath('hub'), hiddenEdgeShardPath('far0')]));
      expect(await paths('gone2')).not.toContain(hiddenEdgeShardPath('far0'));
    });
  });

  it('refuses a node add when the receipt does not count the hidden edge shards', async () => {
    const checkpoint = [patch(1, add('n', 1), add('m', 2)), patch(2, edge('n', 'm', 3))];
    const tail = [patch(3, add('new', 4))];

    expect(await tailNeighborhood({ checkpoint, tail }, 'out')).toEqual(edges('out n m rel'));
    for (const damage of ['receipt-without-hidden-edge-count', 'receipt-schema-3'] as const) {
      expect(await tailNeighborhood({ checkpoint, tail }, 'out', { damage })).toEqual(UNKNOWN);
      expect(await tailNeighborhood({ checkpoint, tail: [] }, 'out', { damage })).toEqual(edges('out n m rel'));
    }
  });

  it('does not answer when a hidden edge shard that the receipt counts is missing', async () => {
    expect(await tailNeighborhood({ checkpoint: CHECKPOINT, tail: ADD_GONE }, 'out', { damage: 'drop-hidden-edge-shard' }))
      .toEqual({ kind: 'refused', reason: 'checkpoint-shard-invalid' });
  });
});
