/**
 * #1663: neighborhood reads through a checkpoint and a tail, over histories
 * that the public writes can make. Three writers each see part of the others'
 * patches. They add nodes and edges, write properties and remove nodes; a
 * remove either removes the edges that its writer sees or leaves them.
 *
 * Oracle: the visible edges of a JoinReducer replay. No answer may list an
 * edge that the oracle hides. An answer can still miss an edge: the tail adds
 * a node, and the checkpoint holds an edge that waits for it. The checkpoint
 * index does not list such an edge, so `missed` counts exactly that case.
 */
import { describe, expect, it } from 'vitest';
import { Dot } from '../../../../src/domain/crdt/Dot.ts';
import { reducePatches } from '../../../../src/domain/services/JoinReducer.ts';
import { decodeEdgeKey } from '../../../../src/domain/services/KeyCodec.ts';
import type WarpState from '../../../../src/domain/services/state/WarpState.ts';
import Patch from '../../../../src/domain/types/Patch.ts';
import EdgeAdd from '../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../../../src/domain/types/ops/unions.ts';
import { edgesOf, tailNeighborhood, type HarnessPatch } from '../../../helpers/CheckpointTailLifecycleHarness.ts';
import { createRng } from '../../../helpers/seededRng.ts';

const SEEDS = Object.freeze([1, 2, 3, 4, 5, 6]);
const WRITERS = Object.freeze(['abe', 'mid', 'zed']);
const TAILS = Object.freeze([1, 3, 6, 12]);
const DIRECTIONS = Object.freeze(['in', 'out', 'both'] as const);
const PATCHES = 40;

type Entry = { readonly patch: Patch; readonly sha: string };

class History {
  readonly entries: Entry[] = [];
  readonly #names: string[] = [];
  readonly #counters = new Map<string, number>();
  readonly #seen = new Map(WRITERS.map((writer) => [writer, new Set<Entry>()]));

  constructor(readonly rng: ReturnType<typeof createRng>, readonly cascade: boolean) {
    for (let index = 0; index < PATCHES; index += 1) { this.#write(index + 1); }
  }

  #write(lamport: number): void {
    const writer = this.rng.pick([...WRITERS]);
    const seen = this.#seen.get(writer) ?? new Set<Entry>();
    if (this.rng.next() < 0.6) { this.entries.forEach((entry) => seen.add(entry)); }
    const state = reducePatches(this.entries.filter((entry) => seen.has(entry)));
    const patch = new Patch({ writer, lamport, context: {}, ops: this.#ops(writer, state, lamport) });
    const entry = { patch, sha: lamport.toString(16).padStart(40, '0') };
    this.entries.push(entry);
    seen.add(entry);
  }

  #ops(writer: string, state: WarpState, value: number): PatchOp[] {
    const live = [...state.nodeAlive.elements()].sort();
    const roll = this.rng.next();
    if (live.length < 3 || roll < 0.3) { return this.#addNode(writer, live); }
    // An edge write does not check its endpoints: one in ten names the next new node.
    const to = this.rng.next() < 0.1 ? `n${String(this.#names.length)}` : this.rng.pick(live);
    if (roll < 0.55) { return [this.#edge(writer, this.rng.pick(live), to)]; }
    return roll < 0.62 ? this.#removeNode(state, this.rng.pick(live)) : [new NodePropSet(this.rng.pick(live), 'k', value)];
  }

  #addNode(writer: string, live: readonly string[]): PatchOp[] {
    const gone = this.#names.filter((name) => !live.includes(name));
    const again = gone.length > 0 && this.rng.next() < 0.3;
    const name = again ? this.rng.pick(gone) : `n${String(this.#names.length)}`;
    if (!again) { this.#names.push(name); }
    const added = new NodeAdd(name, this.#dot(writer));
    return live.length > 0 && this.rng.next() < 0.5 ? [added, this.#edge(writer, this.rng.pick([...live]), name)] : [added];
  }

  #removeNode(state: WarpState, node: string): PatchOp[] {
    const edges = [...state.edgeAlive.elements()]
      .map((key) => ({ ...decodeEdgeKey(key), observedDots: [...state.edgeAlive.getDots(key)] }))
      .filter(({ from, to }) => this.cascade && (from === node || to === node));
    return [...edges.map((edge) => new EdgeRemove(edge)), new NodeRemove(node, [...state.nodeAlive.getDots(node)])];
  }

  #edge(writer: string, from: string, to: string): EdgeAdd {
    return new EdgeAdd({ from, to, label: 'rel', dot: this.#dot(writer) });
  }

  #dot(writer: string): Dot {
    const counter = (this.#counters.get(writer) ?? 0) + 1;
    this.#counters.set(writer, counter);
    return new Dot(writer, counter);
  }
}

const harnessPatches = (entries: readonly Entry[]): readonly HarnessPatch[] =>
  entries.map(({ patch, sha }) => ({ writer: patch.writer, lamport: patch.lamport, sha, ops: patch.ops }));

/** Whether each edge that the answer missed was at the checkpoint, and hidden there. */
function waitedAtCheckpoint(state: WarpState, missed: readonly string[]): boolean {
  const held = [...state.edgeAlive.elements()].map(decodeEdgeKey).flatMap(({ from, to, label }) =>
    [`out ${from} ${to} ${label}`, `in ${to} ${from} ${label}`]);
  return missed.every((edge) => held.includes(edge));
}

describe('neighborhood reads through a checkpoint and a tail (#1663)', () => {
  it.each([['removes the edges that it sees', true], ['leaves the edges', false]])('when a node remove %s', { timeout: 60_000 }, async (_name, cascade) => {
    const total = { answered: 0, refused: 0, missed: 0 };
    for (const seed of SEEDS) {
      const { entries } = new History(createRng(seed), cascade);
      const full = reducePatches(entries);
      for (const size of TAILS) {
        const head = entries.slice(0, -size);
        const state = reducePatches(head);
        const scenario = { checkpoint: harnessPatches(head), tail: harnessPatches(entries.slice(-size)) };
        for (const node of new Set([...state.nodeAlive.elements(), ...full.nodeAlive.elements()])) {
          for (const direction of DIRECTIONS) {
            const label = `seed ${String(seed)} tail ${String(size)} ${direction} ${node}`;
            const truth = edgesOf(full, node, direction);
            const read = await tailNeighborhood(scenario, direction, { node, checkpointState: state, limit: 2 });
            if (read.kind === 'refused') {
              total.refused += 1;
              continue;
            }
            expect(truth, label).toEqual(expect.arrayContaining([...read.edges]));
            const missed = truth.filter((edge) => !read.edges.includes(edge));
            expect(waitedAtCheckpoint(state, missed), label).toBe(true);
            total[missed.length === 0 ? 'answered' : 'missed'] += 1;
          }
        }
      }
    }
    expect(total.answered).toBeGreaterThan(total.refused);
  });
});
