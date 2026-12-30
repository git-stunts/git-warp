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
import { HIDDEN_EDGE_LIMIT } from '../../../../../src/domain/artifacts/HiddenEdgeRecord.ts';
import { Dot, encodeDot } from '../../../../../src/domain/crdt/Dot.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import {
  edgesOf, replay, stepsOf, tailNeighborhood, tailWalk, type HarnessPatch,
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

  it('refuses every node when the tail adds a node with more hidden edges than a record lists', async () => {
    const hub = (count: number): HarnessPatch =>
      patch(3, ...Array.from({ length: count }, (_, index) => edge('hub', `far${String(index)}`, index + 10)));
    const tail = [patch(4, add('hub', 9))];
    const checkpoint = CHECKPOINT.slice(0, 2);
    const visible = edges('out n gone rel', 'out n m rel');

    expect(await tailNeighborhood({ checkpoint: [...checkpoint, hub(HIDDEN_EDGE_LIMIT)], tail }, 'out')).toEqual(visible);
    expect(await tailNeighborhood({ checkpoint: [...checkpoint, hub(HIDDEN_EDGE_LIMIT + 1)], tail }, 'out')).toEqual(REFUSED);
    expect(await tailNeighborhood({ checkpoint: [...checkpoint, hub(HIDDEN_EDGE_LIMIT + 1)], tail: [patch(4, add('new', 9))] }, 'out'))
      .toEqual(visible);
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
