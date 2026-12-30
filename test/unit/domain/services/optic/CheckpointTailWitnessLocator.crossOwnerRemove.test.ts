/**
 * #1648: a bounded checkpoint-tail read decides a remove by the dots that it
 * lists, not by the node that it names. The read gives the answer of
 * `materialize()`, or it refuses. An ordinary remove of another node does not
 * make it refuse.
 *
 * Oracle: a JoinReducer replay of every order of all the operations.
 */

import { describe, expect, it } from 'vitest';
import { Dot, encodeDot } from '../../../../../src/domain/crdt/Dot.ts';
import { NODE_LIVE_DOT_LIMIT } from '../../../../../src/domain/artifacts/NodeLiveDots.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import PropSet from '../../../../../src/domain/types/ops/PropSet.ts';
import {
  HARNESS_KEY as KEY,
  HARNESS_NODE as NODE,
  materializedValue,
  replay,
  stepsOf,
  tailLiveness,
  tailRead,
  type HarnessPatch,
  type HarnessScenario,
} from '../../../../helpers/CheckpointTailLifecycleHarness.ts';

const REFUSED = { kind: 'refused', reason: 'tail-node-remove-needs-raw-liveness-witnesses' };
const ADD_REFUSED = { kind: 'refused', reason: 'tail-node-add-needs-checkpoint-lifecycle-witnesses' };
const sha = (writer: string, lamport: number): string => `${writer === 'A' ? 'aaaa' : 'bbbb'}${String(lamport).padStart(4, '0')}`;
const patch = (writer: string, lamport: number, ...ops: HarnessPatch['ops']): HarnessPatch =>
  ({ writer, lamport, sha: sha(writer, lamport), ops });
const add = (node: string, writer: string, counter: number): NodeAdd => new NodeAdd(node, Dot.create(writer, counter));
const remove = (node: string, ...dots: readonly (readonly [string, number])[]): NodeRemove =>
  new NodeRemove(node, dots.map(([writer, counter]) => encodeDot(Dot.create(writer, counter))));

/** The checkpoint adds another node and the read node in one patch, then writes the property. */
const CHECKPOINT = [
  patch('A', 1, add('other', 'A', 1), add(NODE, 'A', 2)),
  patch('A', 2, new PropSet(NODE, KEY, 'v')),
];

async function reads(scenario: HarnessScenario, options: Readonly<{ recordsAbsent?: boolean }> = {}): Promise<readonly [
  Awaited<ReturnType<typeof tailLiveness>>, Awaited<ReturnType<typeof tailRead>>]> {
  return [await tailLiveness(scenario, options), await tailRead(scenario, options)];
}

const alive = [{ kind: 'liveness', alive: true }, { kind: 'value', value: 'v' }];
const dead = [{ kind: 'liveness', alive: false }, { kind: 'value', value: null }];

describe('a tail remove that names another node (#1648)', () => {
  it('ends the read node when it lists its dot', async () => {
    const scenario = { checkpoint: CHECKPOINT, tail: [patch('B', 3, remove('other', ['A', 2]))] };
    expect(materializedValue(scenario)).toBeNull();

    expect(await reads(scenario)).toEqual(dead);
  });

  it('answers when it is an ordinary remove of the other node', async () => {
    const scenario = { checkpoint: CHECKPOINT, tail: [patch('B', 3, remove('other', ['A', 1]))] };
    expect(materializedValue(scenario)).toBe('v');

    expect(await reads(scenario)).toEqual(alive);
  });

  it('answers when a later add of the read node survives', async () => {
    const scenario = {
      checkpoint: [...CHECKPOINT, patch('B', 3, add(NODE, 'B', 1))],
      tail: [patch('A', 4, remove('other', ['A', 2]))],
    };
    expect(materializedValue(scenario)).toBe('v');

    expect(await reads(scenario)).toEqual(alive);
  });

  it('ends the read node when the checkpoint holds a tombstone for its other dot', async () => {
    const scenario = {
      checkpoint: [...CHECKPOINT, patch('B', 3, add(NODE, 'B', 1)), patch('B', 4, remove('other', ['B', 1]))],
      tail: [patch('A', 5, remove('other', ['A', 2]))],
    };
    expect(materializedValue(scenario)).toBeNull();

    expect(await reads(scenario)).toEqual(dead);
  });

  it('ends a tail add of the read node, in either order', async () => {
    const checkpoint = [patch('A', 1, add('other', 'A', 1))];
    const adds = patch('A', 2, add(NODE, 'A', 2), new PropSet(NODE, KEY, 'v'));
    const removes = patch('B', 3, remove('other', ['A', 2]));
    for (const tail of [[adds, removes], [removes, adds]]) {
      expect(materializedValue({ checkpoint, tail })).toBeNull();
      expect(await reads({ checkpoint, tail })).toEqual(dead);
    }
  });

  it('ends the read node when it removes a dot that the two nodes hold', async () => {
    const scenario = {
      checkpoint: [patch('A', 1, add('other', 'A', 1), add(NODE, 'A', 1)), patch('A', 2, new PropSet(NODE, KEY, 'v'))],
      tail: [patch('B', 3, remove('other', ['A', 1]))],
    };
    expect(materializedValue(scenario)).toBeNull();

    expect(await reads(scenario)).toEqual(dead);
  });

  it('answers when the latest add is dead and a concurrent add keeps the node live', async () => {
    // B and A add the node with one clock. B sorts after A, so the birth event is B's, and B removes its own add.
    const scenario = {
      checkpoint: [
        patch('A', 1, add(NODE, 'A', 1), add('other', 'A', 2)), patch('B', 1, add(NODE, 'B', 1)),
        patch('B', 2, remove(NODE, ['B', 1])), patch('A', 3, new PropSet(NODE, KEY, 'v')),
      ],
      tail: [patch('A', 4, remove('other', ['A', 2]))],
    };
    expect(materializedValue(scenario)).toBe('v');

    expect(await reads(scenario)).toEqual(alive);
  });

  it('refuses only when the tail removes every stored dot of a node that has more', async () => {
    const adds = Array.from({ length: NODE_LIVE_DOT_LIMIT + 1 }, (_, index) => patch('A', index + 2, add(NODE, 'A', index + 10)));
    const checkpoint = [patch('A', 1, add('other', 'A', 1)), ...adds, patch('A', 90, new PropSet(NODE, KEY, 'v'))];
    const removes = (count: number): HarnessPatch =>
      patch('B', 91, remove('other', ...Array.from({ length: count }, (_, index) => ['A', index + 10] as const)));

    expect(await reads({ checkpoint, tail: [removes(NODE_LIVE_DOT_LIMIT - 1)] })).toEqual(alive);
    expect(await reads({ checkpoint, tail: [removes(NODE_LIVE_DOT_LIMIT)] })).toEqual([REFUSED, REFUSED]);
    expect(await reads({ checkpoint: checkpoint.filter((entry) => entry !== adds.at(-1)), tail: [removes(NODE_LIVE_DOT_LIMIT)] })).toEqual(dead);
  });

  it('refuses a tail add whose dot the checkpoint can hold tombstoned under another node', async () => {
    // The first patch adds and removes `other` with the dot that the tail add of the read node repeats.
    const removed = [patch('A', 1, add('other', 'A', 2)), patch('B', 2, remove('other', ['A', 2]))];
    const tail = [patch('A', 3, add(NODE, 'A', 2), new PropSet(NODE, KEY, 'v'))];
    expect(materializedValue({ checkpoint: removed, tail })).toBeNull();

    expect(await reads({ checkpoint: removed, tail })).toEqual([ADD_REFUSED, ADD_REFUSED]);
  });

  it('answers a tail add above the highest tombstoned dot of its writer, and refuses it under an earlier receipt schema', async () => {
    const checkpoint = [patch('A', 1, add('other', 'A', 2)), patch('B', 2, remove('other', ['A', 2]))];
    const tail = [patch('A', 3, add(NODE, 'A', 3), new PropSet(NODE, KEY, 'v'))];
    expect(materializedValue({ checkpoint, tail })).toBe('v');

    expect(await reads({ checkpoint, tail })).toEqual(alive);
    for (const damage of ['receipt-schema-2', 'receipt-schema-3'] as const) {
      expect(await tailLiveness({ checkpoint, tail }, { damage })).toEqual(ADD_REFUSED);
      expect(await tailRead({ checkpoint, tail }, { damage })).toEqual(ADD_REFUSED);
    }
  });

  it('refuses a live node, and answers for a dead one, when the index root has no lifecycle records', async () => {
    const tail = [patch('B', 9, remove('other', ['A', 1]))];

    expect(await reads({ checkpoint: CHECKPOINT, tail }, { recordsAbsent: true })).toEqual([REFUSED, REFUSED]);
    expect(await reads({ checkpoint: [patch('A', 1, add('other', 'A', 1))], tail }, { recordsAbsent: true })).toEqual(dead);
  });
});
