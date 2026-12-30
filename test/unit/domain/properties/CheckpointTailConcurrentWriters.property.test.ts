/**
 * #1648: bounded node reads through a checkpoint and a tail, over ordinary
 * histories of concurrent writers. Each remove lists dots that its writer saw
 * under the node that it names.
 *
 * Oracles: a JoinReducer replay gives the answer. The read before #1648 gives
 * the refusals: on this history it refused only when the tail removes the node
 * that is read. So a checkpoint that a replica can hold must refuse nothing.
 * A checkpoint that holds a remove without the add that it observed can refuse
 * a later add of that writer, and nothing else.
 */
import { describe, expect, it } from 'vitest';
import { reducePatches } from '../../../../src/domain/services/JoinReducer.ts';
import { projectState } from '../../../../src/domain/services/state/StateSerializer.ts';
import type WarpState from '../../../../src/domain/services/state/WarpState.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import { tailLiveness, tailRead } from '../../../helpers/CheckpointTailLifecycleHarness.ts';
import ConcurrentHistory, { harnessPatchesOf, type HistoryEntry } from '../../../helpers/ConcurrentHistory.ts';

const SEEDS = Object.freeze(Array.from({ length: 24 }, (_, index) => index + 1));
const CUTS = 4;
const ADD_REFUSAL = 'tail-node-add-needs-checkpoint-lifecycle-witnesses';

type Case = Readonly<{ label: string; checkpoint: readonly HistoryEntry[]; tail: readonly HistoryEntry[]; full: WarpState }>;

function cases(cut: 'causalCut' | 'fetchedCut'): readonly Case[] {
  return SEEDS.flatMap((seed) => {
    const history = new ConcurrentHistory(seed, { patches: 24, cascade: true });
    const full = reducePatches(history.entries);
    return Array.from({ length: CUTS }, (_, index) => {
      const checkpoint = history[cut]();
      return { label: `seed ${String(seed)} cut ${String(index)}`, checkpoint, full,
        tail: history.entries.filter((entry) => !checkpoint.includes(entry)) };
    });
  });
}

/** Reads every node both ways. Returns the refused nodes with their causes. */
async function refusals({ label, checkpoint, tail, full }: Case): Promise<readonly (readonly [string, string])[]> {
  const refused: (readonly [string, string])[] = [];
  const scenario = { checkpoint: harnessPatchesOf(checkpoint), tail: harnessPatchesOf(tail) };
  const checkpointState = reducePatches(checkpoint);
  const visible = projectState(full);
  for (const node of new Set(full.nodeAlive.entries.keys())) {
    const options = { node, checkpointState };
    const value = visible.props.find((row) => row.node === node && row.key === 'k')?.value ?? null;
    for (const [read, truth] of [
      [await tailLiveness(scenario, options), { kind: 'liveness', alive: visible.nodes.includes(node) }],
      [await tailRead(scenario, options), { kind: 'value', value }],
    ] as const) {
      if (read.kind === 'refused') {
        refused.push([node, read.reason]);
      } else {
        expect(read, `${label} ${node}`).toEqual(truth);
      }
    }
  }
  return refused;
}

/** Whether a node is live although the dot of its latest add is not: one more writer added it. */
function livesByAnotherDot(checkpoint: readonly HistoryEntry[]): boolean {
  const state = reducePatches(checkpoint);
  return [...state.nodeAlive.elements()].some((node) => {
    const birth = state.nodeBirthEvent.get(node);
    const op = checkpoint.find(({ sha }) => sha === birth?.patchSha)?.patch.ops[birth?.opIndex ?? 0];
    return op instanceof NodeAdd && state.nodeAlive.isTombstoned(`${op.dot.writerId}:${String(op.dot.counter)}`);
  });
}

describe('bounded node reads over the histories of concurrent writers (#1648)', () => {
  it('answers every read of a checkpoint that a replica can hold', { timeout: 120_000 }, async () => {
    const closed = cases('causalCut');
    for (const entry of closed) {
      expect(await refusals(entry), entry.label).toEqual([]);
    }
    expect(closed.filter(({ checkpoint }) => livesByAnotherDot(checkpoint)).length).toBeGreaterThan(0);
  });

  it('refuses only a tail add when the checkpoint holds removes without their adds', { timeout: 120_000 }, async () => {
    for (const entry of cases('fetchedCut')) {
      const added = new Set(entry.tail.flatMap(({ patch }) => patch.ops.flatMap((op) => op instanceof NodeAdd ? [op.node] : [])));
      for (const [node, cause] of await refusals(entry)) {
        expect([cause, added.has(node)], `${entry.label} ${node}`).toEqual([ADD_REFUSAL, true]);
      }
    }
  });
});
