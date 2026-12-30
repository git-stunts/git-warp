/**
 * #1663: neighborhood reads through a checkpoint and a tail, over histories
 * that the public writes can make (ConcurrentHistory). A remove either takes
 * the edges that its writer sees or leaves them, and an edge can come before
 * its node.
 *
 * Oracle: the visible edges of a JoinReducer replay. Every answer is equal to
 * it: no edge that the oracle hides, and none missed. A hidden edge limit of 1
 * or 2 makes many nodes go over it (#1682).
 */
import { describe, expect, it } from 'vitest';
import { reducePatches } from '../../../../src/domain/services/JoinReducer.ts';
import { edgesOf, tailNeighborhood } from '../../../helpers/CheckpointTailLifecycleHarness.ts';
import ConcurrentHistory, { harnessPatchesOf } from '../../../helpers/ConcurrentHistory.ts';

const SEEDS = Object.freeze(Array.from({ length: 16 }, (_, index) => index + 1));
const CUTS = 3;
const DIRECTIONS = Object.freeze(['in', 'out', 'both'] as const);

describe('neighborhood reads through a checkpoint and a tail (#1663)', () => {
  it.each([
    ['takes the edges that it sees', true, 'causalCut', undefined],
    ['leaves the edges', false, 'causalCut', undefined],
    ['leaves the edges and a record lists 1 of them', false, 'causalCut', 1],
    ['leaves the edges and a record lists 2 of them', false, 'causalCut', 2],
    ['leaves the edges, a record lists 1 and the checkpoint misses causes', false, 'fetchedCut', 1],
    ['leaves the edges and the checkpoint misses causes', false, 'fetchedCut', undefined],
  ] as const)('when a node remove %s', { timeout: 120_000 }, async (_name, cascade, cut, hiddenEdgeLimit) => {
    const total = { answered: 0, refused: 0 };
    for (const seed of SEEDS) {
      const history = new ConcurrentHistory(seed, { patches: 24, cascade });
      const full = reducePatches(history.entries);
      for (let index = 0; index < CUTS; index += 1) {
        const checkpoint = history[cut]();
        const checkpointState = reducePatches(checkpoint);
        const tail = history.entries.filter((entry) => !checkpoint.includes(entry));
        const scenario = { checkpoint: harnessPatchesOf(checkpoint), tail: harnessPatchesOf(tail) };
        for (const node of new Set([...checkpointState.nodeAlive.elements(), ...full.nodeAlive.elements()])) {
          for (const direction of DIRECTIONS) {
            const read = await tailNeighborhood(scenario, direction, { node, checkpointState, limit: 2, ...(hiddenEdgeLimit === undefined ? {} : { hiddenEdgeLimit }) });
            total[read.kind === 'refused' ? 'refused' : 'answered'] += 1;
            if (read.kind === 'edges') {
              expect(read.edges, `seed ${String(seed)} cut ${String(index)} ${direction} ${node}`).toEqual(edgesOf(full, node, direction));
            }
          }
        }
      }
    }
    expect(total.answered).toBeGreaterThan(0);
    expect(total.refused).toBeGreaterThan(0);
  });
});
