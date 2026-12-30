/**
 * #1663: an edge is visible only while both of its endpoints are live. A node
 * remove leaves the edges of the node in place when its writer did not see
 * them, or did not ask to remove them. So a tail without an edge operation can
 * hide an edge that the checkpoint index lists. A bounded neighborhood or
 * traversal read then refuses. A tail that changes only other nodes does not
 * make it refuse.
 *
 * Oracle: a JoinReducer replay of all the operations.
 */

import { describe, expect, it } from 'vitest';
import { Dot, encodeDot } from '../../../../../src/domain/crdt/Dot.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import {
  edgesOf,
  replay,
  stepsOf,
  tailNeighborhood,
  tailWalk,
  type HarnessEdges,
  type HarnessPatch,
  type HarnessWalk,
} from '../../../../helpers/CheckpointTailLifecycleHarness.ts';

const REFUSED = { kind: 'refused', reason: 'tail-node-remove-needs-raw-liveness-witnesses' };
const patch = (writer: string, lamport: number, ...ops: HarnessPatch['ops']): HarnessPatch =>
  ({ writer, lamport, sha: `${writer.toLowerCase().repeat(4)}${String(lamport).padStart(4, '0')}`, ops });
const add = (node: string, writer: string, counter: number): NodeAdd => new NodeAdd(node, Dot.create(writer, counter));
const remove = (node: string, ...dots: readonly (readonly [string, number])[]): NodeRemove =>
  new NodeRemove(node, dots.map(([writer, counter]) => encodeDot(Dot.create(writer, counter))));
const edge = (from: string, to: string, counter: number): EdgeAdd =>
  new EdgeAdd({ from, to, label: 'rel', dot: Dot.create('A', counter) });

/** n -> m -> far, and two nodes without edges. A adds each node except `far`, which B adds. */
const CHECKPOINT = [
  patch('A', 1, add('n', 'A', 1), add('m', 'A', 2), add('lone', 'A', 3)),
  patch('B', 2, add('far', 'B', 1), add('lone2', 'B', 2)),
  patch('A', 3, edge('n', 'm', 4), edge('m', 'far', 5)),
];

type Reads = Readonly<{ out: HarnessEdges; in: HarnessEdges; walk: HarnessWalk }>;

async function reads(tail: readonly HarnessPatch[], checkpoint: readonly HarnessPatch[] = CHECKPOINT): Promise<Reads> {
  const scenario = { checkpoint, tail };
  return {
    out: await tailNeighborhood(scenario, 'out'),
    in: await tailNeighborhood(scenario, 'in', { node: 'm' }),
    walk: await tailWalk(scenario),
  };
}

const VISIBLE = {
  out: { kind: 'edges', edges: ['out n m rel'] },
  in: { kind: 'edges', edges: ['in m n rel'] },
  walk: { kind: 'nodes', nodes: ['far', 'm', 'n'] },
};
const truth = (tail: readonly HarnessPatch[]): readonly string[] => edgesOf(replay(stepsOf([...CHECKPOINT, ...tail])), 'n', 'out');

describe('a tail that removes the endpoint of an edge (#1663)', () => {
  it('refuses when the tail removes the neighbor or the node itself', async () => {
    for (const removed of [remove('m', ['A', 2]), remove('n', ['A', 1])]) {
      const tail = [patch('B', 4, removed)];
      expect(truth(tail)).toEqual([]);
      expect(await reads(tail)).toEqual({ out: REFUSED, in: REFUSED, walk: REFUSED });
    }
  });

  it('refuses a walk whose second step loses its endpoint, and still answers the first step', async () => {
    const tail = [patch('A', 4, remove('far', ['B', 1]))];

    expect(await reads(tail)).toEqual({ ...VISIBLE, walk: REFUSED });
  });

  it('refuses when the remove names another node and lists the dot of the endpoint', async () => {
    const tail = [patch('B', 4, remove('lone', ['A', 2]))];
    expect(truth(tail)).toEqual([]);

    expect(await tailNeighborhood({ checkpoint: CHECKPOINT, tail }, 'out')).toEqual(REFUSED);
  });

  it('answers when the tail adds or removes only other nodes', async () => {
    for (const tail of [
      [patch('A', 4, add('new', 'A', 6))],
      [patch('A', 4, remove('lone', ['A', 3]))],
      [patch('A', 4, remove('lone2', ['B', 2]))],
      [patch('A', 4, remove('lone', ['A', 3])), patch('B', 5, remove('lone2', ['B', 2]), add('lone', 'B', 3))],
    ]) {
      expect(truth(tail)).toEqual(['out n m rel']);
      expect(await reads(tail)).toEqual(VISIBLE);
    }
  });

  it('answers when the tail adds the removed endpoint again', async () => {
    const tail = [patch('B', 4, remove('m', ['A', 2])), patch('A', 5, add('m', 'A', 6))];
    expect(truth(tail)).toEqual(['out n m rel']);

    expect(await reads(tail)).toEqual(VISIBLE);
  });

  it('answers while one of two adds of the endpoint stays, and refuses when the tail removes the last one', async () => {
    const twoAdds = [...CHECKPOINT, patch('B', 4, add('m', 'B', 3))];
    const latestIsDead = [...twoAdds, patch('A', 5, remove('m', ['B', 3]))];

    expect(await tailNeighborhood({ checkpoint: twoAdds, tail: [patch('A', 6, remove('m', ['B', 3]))] }, 'out')).toEqual(VISIBLE.out);
    expect(await tailNeighborhood({ checkpoint: latestIsDead, tail: [patch('A', 6, remove('lone', ['A', 3]))] }, 'out')).toEqual(VISIBLE.out);
    expect(await tailNeighborhood({ checkpoint: latestIsDead, tail: [patch('A', 6, remove('m', ['A', 2]))] }, 'out')).toEqual(REFUSED);
  });

  it('reads no checkpoint patch', async () => {
    // The scenario does not serve the patches that added the nodes.
    const checkpointState = replay(stepsOf(CHECKPOINT));
    const tail = [patch('A', 4, remove('lone', ['A', 3]))];

    expect(await tailNeighborhood({ checkpoint: CHECKPOINT.slice(-1), tail }, 'out', { checkpointState })).toEqual(VISIBLE.out);
  });

  it('answers without endpoint evidence for a node without edges', async () => {
    const tail = [patch('B', 4, remove('lone', ['A', 3]))];

    expect(await tailNeighborhood({ checkpoint: CHECKPOINT, tail }, 'both', { node: 'lone' })).toEqual({ kind: 'edges', edges: [] });
  });

  it('refuses on an index root without lifecycle records when the tail adds a node or removes a node dot', async () => {
    const options = { recordsAbsent: true };

    expect(await tailNeighborhood({ checkpoint: CHECKPOINT, tail: [patch('A', 4, add('new', 'A', 6))] }, 'out', options))
      .toEqual({ kind: 'refused', reason: 'tail-node-add-needs-checkpoint-lifecycle-witnesses' });
    expect(await tailNeighborhood({ checkpoint: CHECKPOINT, tail: [] }, 'out', options)).toEqual(VISIBLE.out);
    expect(await tailNeighborhood({ checkpoint: CHECKPOINT, tail: [patch('A', 4, remove('lone', ['A', 3]))] }, 'out', options)).toEqual(REFUSED);
  });
});
