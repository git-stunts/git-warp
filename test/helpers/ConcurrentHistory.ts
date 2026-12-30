import { Dot } from '../../src/domain/crdt/Dot.ts';
import { reducePatches } from '../../src/domain/services/JoinReducer.ts';
import { decodeEdgeKey } from '../../src/domain/services/KeyCodec.ts';
import type WarpState from '../../src/domain/services/state/WarpState.ts';
import Patch from '../../src/domain/types/Patch.ts';
import EdgeAdd from '../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../src/domain/types/ops/unions.ts';
import type { HarnessPatch } from './CheckpointTailLifecycleHarness.ts';
import { createRng } from './seededRng.ts';

/** One patch and the patches that its writer had when it wrote it. */
export type HistoryEntry = Readonly<{ patch: Patch; sha: string; seen: ReadonlySet<HistoryEntry> }>;

type Rng = ReturnType<typeof createRng>;

const WRITERS = Object.freeze(['ann', 'moe', 'zoe']);

/**
 * A history that the public writes can make, from one seed. Three writers
 * each see a part of the others' patches, and their clocks follow from what
 * they see. So writers add the same node concurrently, and a remove misses
 * what its writer did not see. A remove lists the dots that its writer sees
 * under the node; it takes the edges of the node with it when `cascade` is
 * true, and leaves them when it is false. An edge can come before its node.
 */
export default class ConcurrentHistory {
  readonly entries: readonly HistoryEntry[];
  readonly #rng: Rng;
  readonly #cascade: boolean;
  readonly #names: string[] = [];
  readonly #counters = new Map<string, number>();

  constructor(seed: number, options: Readonly<{ patches: number; cascade: boolean }>) {
    this.#rng = createRng(seed);
    this.#cascade = options.cascade;
    const written: HistoryEntry[] = [];
    const views = new Map(WRITERS.map((writer) => [writer, new Set<HistoryEntry>()]));
    for (let index = 0; index < options.patches; index += 1) {
      written.push(this.#write(written, views));
    }
    this.entries = Object.freeze(written);
  }

  /** The patches that two of the entries had seen, with those entries: a set that a replica can hold. */
  causalCut(): readonly HistoryEntry[] {
    const tips = [this.#rng.pick([...this.entries]), this.#rng.pick([...this.entries])];
    return this.entries.filter((entry) => tips.some((tip) => tip === entry || tip.seen.has(entry)));
  }

  /** A prefix of each writer chain, which can hold a remove without the add that it observed. */
  fetchedCut(): readonly HistoryEntry[] {
    const kept = WRITERS.flatMap((writer) => {
      const chain = this.entries.filter(({ patch }) => patch.writer === writer);
      return chain.slice(0, this.#rng.nextInt(0, chain.length + 1));
    });
    return this.entries.filter((entry) => kept.includes(entry));
  }

  #write(written: readonly HistoryEntry[], views: ReadonlyMap<string, Set<HistoryEntry>>): HistoryEntry {
    const writer = this.#rng.pick([...WRITERS]);
    const view = views.get(writer) ?? new Set<HistoryEntry>();
    if (this.#rng.next() < 0.45) {
      (views.get(this.#rng.pick([...WRITERS])) ?? []).forEach((entry) => view.add(entry));
    }
    const seen = new Set(view);
    const lamport = Math.max(0, ...[...seen].map(({ patch }) => patch.lamport)) + 1;
    const state = reducePatches(written.filter((entry) => seen.has(entry)));
    const entry = {
      patch: new Patch({ writer, lamport, context: {}, ops: this.#ops(writer, state, written.length) }),
      sha: (written.length + 1).toString(16).padStart(40, '0'),
      seen,
    };
    view.add(entry);
    return entry;
  }

  #ops(writer: string, state: WarpState, value: number): PatchOp[] {
    const live = [...state.nodeAlive.elements()].sort();
    const roll = this.#rng.next();
    if (live.length < 3 || roll < 0.4) { return this.#addNode(writer, live, value); }
    if (roll < 0.6) { return [this.#edge(writer, this.#rng.pick(live), this.#edgeTarget(live))]; }
    return roll < 0.75 ? this.#removeNode(state, this.#rng.pick(live)) : [new NodePropSet(this.#rng.pick(live), 'k', value)];
  }

  /** An edge write does not check its endpoints: one in ten names the next new node. */
  #edgeTarget(live: readonly string[]): string {
    return this.#rng.next() < 0.1 ? `n${String(this.#names.length)}` : this.#rng.pick([...live]);
  }

  /** Half of the adds take a name that a writer used before; the node can be live, removed, or not seen. */
  #addNode(writer: string, live: readonly string[], value: number): PatchOp[] {
    const again = this.#names.length > 0 && this.#rng.next() < 0.5;
    const name = again ? this.#rng.pick([...this.#names]) : `n${String(this.#names.length)}`;
    if (!again) { this.#names.push(name); }
    const added = [new NodeAdd(name, this.#dot(writer)), new NodePropSet(name, 'k', value)];
    return live.length > 0 && this.#rng.next() < 0.4 ? [...added, this.#edge(writer, this.#rng.pick([...live]), name)] : added;
  }

  #removeNode(state: WarpState, node: string): PatchOp[] {
    const edges = [...state.edgeAlive.elements()]
      .map((key) => ({ ...decodeEdgeKey(key), observedDots: [...state.edgeAlive.getDots(key)] }))
      .filter(({ from, to }) => this.#cascade && (from === node || to === node));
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

export function harnessPatchesOf(entries: readonly HistoryEntry[]): readonly HarnessPatch[] {
  return entries.map(({ patch, sha }) => ({ writer: patch.writer, lamport: patch.lamport, sha, ops: patch.ops }));
}
