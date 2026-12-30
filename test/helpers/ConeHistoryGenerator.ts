import PatchEntry from '../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../src/domain/crdt/Dot.ts';
import { applyFast } from '../../src/domain/services/JoinReducer.ts';
import { CONTENT_PROPERTY_KEY, encodeEdgeKey, encodeLegacyEdgePropNode } from '../../src/domain/services/KeyCodec.ts';
import WarpState from '../../src/domain/services/state/WarpState.ts';
import BlobValue from '../../src/domain/types/ops/BlobValue.ts';
import EdgeAdd from '../../src/domain/types/ops/EdgeAdd.ts';
import EdgePropSet from '../../src/domain/types/ops/EdgePropSet.ts';
import EdgeRemove from '../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../src/domain/types/ops/NodeRemove.ts';
import PropertyClear from '../../src/domain/types/ops/PropertyClear.ts';
import PropSet from '../../src/domain/types/ops/PropSet.ts';
import type { PatchOp } from '../../src/domain/types/ops/unions.ts';
import EntityAdmissionBoundary from '../../src/domain/types/EntityAdmissionBoundary.ts';
import EntityAdmissionOrigin from '../../src/domain/types/EntityAdmissionOrigin.ts';
import Patch from '../../src/domain/types/Patch.ts';
import ObservedWriteFrontier from '../../src/domain/types/ObservedWriteFrontier.ts';
import ObservedWriterHead from '../../src/domain/types/ObservedWriterHead.ts';
import { createRng } from './seededRng.ts';

type Rng = ReturnType<typeof createRng>;

/** Shape of one generated multi-writer history. */
export type ConeHistoryShape = {
  readonly writers: number;
  readonly patches: number;
  readonly nodes: number;
  readonly maxOps: number;
  /** Probability that a writer first observes another writer's chain. */
  readonly syncChance: number;
  /** The graph the recorded observed frontiers name; `oracle` when omitted. */
  readonly graph?: string;
  /** The counter each writer's first dot follows; 0 when omitted. A high base crosses chunk and segment bounds. */
  readonly counterBase?: number;
  /** Also generate byte-content values, malformed ones included, and property clears (#1293). Off, the history of a seed is unchanged. */
  readonly presence?: boolean;
  /** Also tag a new add with the last dot of the writer in the same OR-Set (#1022). No remove names such a dot, because the fold refuses that. Off, the history of a seed is unchanged. */
  readonly sharedAdds?: boolean;
};

/** A generated history: each writer's chain in order, plus the element universe. */
export type ConeHistory = {
  readonly seed: number;
  readonly chains: ReadonlyMap<string, readonly PatchEntry[]>;
  readonly nodeIds: readonly string[];
  readonly edgeKeys: readonly string[];
  readonly opCounts: ReadonlyMap<string, number>;
};

type Writer = {
  readonly id: string;
  readonly view: WarpState;
  readonly seen: Set<string>;
  readonly chain: PatchEntry[];
  /** Per writer chain, how many of its patches this writer has observed (its own included). */
  readonly observed: Map<string, number>;
  clock: number;
  counter: number;
  /** The writer's last dot in each OR-Set, which a shared add tags again. */
  readonly last: Map<'node' | 'edge', Dot>;
};

const LABELS = ['links', 'cites'];
/** Probability that a generated patch also admits one entity (a NodeAdd plus its payload, with its boundary). */
const ENTITY_CHANCE = 0.3;
const KEYS = ['title', 'score'];
/** Probability that an operation of a `presence` history is a content write or a clear. */
const PRESENCE_CHANCE = 0.35;
/** Probability that an add of a `sharedAdds` history tags the writer's last dot. */
const SHARED_CHANCE = 0.4;
/** Values of `_content`: two handles, then values that name no byte content. */
const CONTENT_VALUES = ['h-1', 'h-2', '', 'bad\0handle', null, 7];

/**
 * Generates multi-writer histories the way independent clones produce them.
 *
 * Each writer keeps its own reduced view of the patches it has observed, so
 * removes name the dots that writer actually saw (including other writers'
 * adds, which a fold may receive after the remove), properties race under
 * LWW between writers that have not synced, nodes are cleared and re-added,
 * and legacy `PropSet` forms appear beside canonical ones.
 */
export default class ConeHistoryGenerator {
  readonly #rng: Rng;
  readonly #shape: ConeHistoryShape;
  readonly #seed: number;
  readonly #nodeIds: readonly string[];
  readonly #opCounts = new Map<string, number>();
  /** The dots that more than one add tagged, which no remove may name. */
  readonly #shared = new Set<string>();
  /** The dots that a remove named, which no add may tag again. */
  readonly #removed = new Set<string>();
  #writers: readonly Writer[] = [];
  #shas = 0;

  constructor(seed: number, shape: ConeHistoryShape) {
    this.#seed = seed;
    this.#rng = createRng(seed);
    this.#shape = shape;
    this.#nodeIds = Array.from({ length: shape.nodes }, (_unused, index) => `n${index}`);
  }

  generate(): ConeHistory {
    const writers = Array.from({ length: this.#shape.writers }, (_unused, index): Writer => ({
      id: `w${index}`, view: WarpState.empty(), seen: new Set(), chain: [], observed: new Map(), clock: 0, counter: this.#shape.counterBase ?? 0, last: new Map(),
    }));
    this.#writers = writers;
    for (let index = 0; index < this.#shape.patches; index += 1) {
      const writer = this.#rng.pick(writers);
      if (this.#rng.next() < this.#shape.syncChance) {
        this.#sync(writer, this.#rng.pick(writers));
      }
      this.#commit(writer);
    }
    const edgeKeys = this.#nodeIds.flatMap((from) => this.#nodeIds.flatMap((to) => LABELS.map((label) => encodeEdgeKey(from, to, label))));
    return {
      seed: this.#seed,
      chains: new Map(writers.map((writer) => [writer.id, writer.chain])),
      nodeIds: this.#nodeIds,
      edgeKeys,
      opCounts: this.#opCounts,
    };
  }

  /**
   * Fetches what `other` has observed, the way a clone fetches every writer
   * ref of a lane: each chain up to the patch `other` saw last.
   */
  #sync(writer: Writer, other: Writer): void {
    for (const chainWriter of this.#writers) {
      const count = Math.max(writer.observed.get(chainWriter.id) ?? 0, other.observed.get(chainWriter.id) ?? 0);
      for (const entry of chainWriter.chain.slice(0, count)) {
        if (!writer.seen.has(entry.sha)) {
          writer.seen.add(entry.sha);
          applyFast(writer.view, entry.patch, entry.sha);
          writer.clock = Math.max(writer.clock, entry.patch.lamport);
        }
      }
      if (count > 0) {
        writer.observed.set(chainWriter.id, count);
      }
    }
  }

  /** The heads `writer` has observed, as a Lane patch records them. */
  #frontier(writer: Writer): ObservedWriteFrontier {
    const heads = this.#writers.flatMap((chainWriter) => {
      const head = chainWriter.chain[(writer.observed.get(chainWriter.id) ?? 0) - 1];
      return head === undefined ? [] : [new ObservedWriterHead(chainWriter.id, head.sha, head.patch.lamport)];
    });
    return new ObservedWriteFrontier(this.#shape.graph ?? 'oracle', heads);
  }

  #commit(writer: Writer): void {
    const count = this.#rng.nextInt(1, this.#shape.maxOps + 1);
    const ops = Array.from({ length: count }, () => this.#op(writer));
    const entityAdmissions = this.#rng.next() < ENTITY_CHANCE ? [this.#entity(writer, ops)] : [];
    writer.clock += 1;
    this.#shas += 1;
    const sha = (this.#seed >>> 0).toString(16).padStart(8, '0') + this.#shas.toString(16).padStart(32, '0');
    const observedFrontier = this.#frontier(writer);
    const patch = new Patch({ writer: writer.id, lamport: writer.clock, context: {}, ops, entityAdmissions, observedFrontier });
    const entry = new PatchEntry({ patch, sha });
    writer.chain.push(entry);
    writer.observed.set(writer.id, writer.chain.length);
    writer.seen.add(sha);
    applyFast(writer.view, entry.patch, sha);
  }

  /** Appends one supplied-subject entity admission to `ops` and returns its boundary. */
  #entity(writer: Writer, ops: PatchOp[]): EntityAdmissionBoundary {
    this.#opCounts.set('entity', (this.#opCounts.get('entity') ?? 0) + 1);
    writer.counter += 1;
    const subject = this.#node();
    const operationIndex = ops.length;
    ops.push(new NodeAdd(subject, new Dot(writer.id, writer.counter)), new NodePropSet(subject, 'kind', this.#value()));
    return new EntityAdmissionBoundary({ operationIndex, operationCount: 2, origin: EntityAdmissionOrigin.suppliedSubject() });
  }

  #op(writer: Writer): PatchOp {
    if (this.#shape.presence === true && this.#rng.next() < PRESENCE_CHANCE) {
      return this.#presenceOp();
    }
    const kinds = ['nodeAdd', 'nodeAdd', 'nodeRemove', 'edgeAdd', 'edgeAdd', 'edgeRemove', 'nodeProp', 'nodeProp', 'edgeProp', 'blob'];
    const kind = this.#rng.pick(kinds);
    this.#opCounts.set(kind, (this.#opCounts.get(kind) ?? 0) + 1);
    if (kind === 'nodeAdd') {
      const dot = this.#addDot(writer, 'node');
      return new NodeAdd(this.#node(), dot);
    }
    if (kind === 'nodeRemove') {
      const node = this.#node();
      return new NodeRemove(node, this.#removable(writer.view.nodeAlive.getDots(node)));
    }
    if (kind === 'edgeAdd' || kind === 'edgeRemove') {
      return this.#edgeOp(writer, kind);
    }
    if (kind === 'nodeProp') {
      return this.#nodeProp();
    }
    if (kind === 'edgeProp') {
      return this.#edgeProp();
    }
    return new BlobValue(this.#node(), 'b'.repeat(40));
  }

  /** The dot of the writer's next add: a new one, or the last one again when the shape shares adds. */
  #addDot(writer: Writer, set: 'node' | 'edge'): Dot {
    const last = writer.last.get(set);
    if (this.#shape.sharedAdds === true && this.#rng.next() < SHARED_CHANCE && last !== undefined && !this.#removed.has(Dot.encode(last))) {
      this.#shared.add(Dot.encode(last));
      return last;
    }
    writer.counter += 1;
    const dot = new Dot(writer.id, writer.counter);
    writer.last.set(set, dot);
    return dot;
  }

  /** The dots that a remove names: all it saw, without the shared ones. */
  #removable(dots: Iterable<string>): string[] {
    const named = [...dots].filter((dot) => !this.#shared.has(dot));
    named.forEach((dot) => this.#removed.add(dot));
    return named;
  }

  /** A clear of one node register, or a `_content` write on a node or an edge. */
  #presenceOp(): PatchOp {
    const kind = this.#rng.pick(['clear', 'nodeContent', 'edgeContent']);
    this.#opCounts.set(kind, (this.#opCounts.get(kind) ?? 0) + 1);
    if (kind === 'clear') {
      return new PropertyClear(this.#node(), this.#rng.pick([...KEYS, CONTENT_PROPERTY_KEY]));
    }
    const value = CONTENT_VALUES[this.#rng.nextInt(0, CONTENT_VALUES.length)] ?? null;
    if (kind === 'nodeContent') {
      return new NodePropSet(this.#node(), CONTENT_PROPERTY_KEY, value);
    }
    const [from, to, label] = this.#edge();
    return new EdgePropSet({ from, to, label, key: CONTENT_PROPERTY_KEY, value });
  }

  #edgeOp(writer: Writer, kind: string): PatchOp {
    const [from, to, label] = this.#edge();
    if (kind === 'edgeAdd') {
      return new EdgeAdd({ from, to, label, dot: this.#addDot(writer, 'edge') });
    }
    const observedDots = this.#removable(writer.view.edgeAlive.getDots(encodeEdgeKey(from, to, label)));
    return new EdgeRemove({ from, to, label, observedDots });
  }

  #nodeProp(): PatchOp {
    const node = this.#node();
    const key = this.#rng.pick(KEYS);
    const value = this.#value();
    return this.#rng.next() < 0.5 ? new NodePropSet(node, key, value) : new PropSet(node, key, value);
  }

  #edgeProp(): PatchOp {
    const [from, to, label] = this.#edge();
    const key = this.#rng.pick(KEYS);
    const value = this.#value();
    return this.#rng.next() < 0.5
      ? new EdgePropSet({ from, to, label, key, value })
      : new PropSet(encodeLegacyEdgePropNode(from, to, label), key, value);
  }

  #node(): string {
    return this.#rng.pick([...this.#nodeIds]);
  }

  #edge(): [string, string, string] {
    return [this.#node(), this.#node(), this.#rng.pick(LABELS)];
  }

  #value(): string | number | boolean | null {
    const values: Array<string | number | boolean | null> = ['a', 'b', 1, 2, true, null];
    return values[this.#rng.nextInt(0, values.length)] ?? null;
  }
}

/** A random fold order that keeps each writer's chain order. */
export function interleave(rng: Rng, chains: ReadonlyMap<string, readonly PatchEntry[]>): PatchEntry[] {
  const cursors = [...chains.values()].map((chain) => ({ chain, next: 0 })).filter((cursor) => cursor.chain.length > 0);
  const order: PatchEntry[] = [];
  while (cursors.length > 0) {
    const index = rng.nextInt(0, cursors.length);
    const cursor = cursors[index]!;
    order.push(cursor.chain[cursor.next]!);
    cursor.next += 1;
    if (cursor.next === cursor.chain.length) {
      cursors.splice(index, 1);
    }
  }
  return order;
}
