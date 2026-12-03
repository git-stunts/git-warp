import type PatchEntry from '../../../src/domain/artifacts/PatchEntry.ts';
import { Dot } from '../../../src/domain/crdt/Dot.ts';
import EdgeAdd from '../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../src/domain/types/ops/NodePropSet.ts';
import type { PatchOp } from '../../../src/domain/types/ops/unions.ts';
import itemAt from './ListItem.ts';
import PatchMint from './PatchMint.ts';
import SeededPicker from './SeededPicker.ts';

const WRITERS = ['ana', 'ben', 'cyd', 'dee'];
const LABELS = ['follows', 'likes', 'cites', 'owns'];
/** The loaded graph of the ledger workload. */
export const EDGE_UPSERT_SHAPE = Object.freeze({ nodes: 1_000, edges: 3_000 });
const LOAD_OPS_PER_PATCH = 50;

/**
 * The fixed shares of the measured saves (#816 ruling Q-2, fixed before the
 * first measurement). An idempotent sync re-asserts the relationships it
 * sees, so a re-add of a live edge is the largest share; the rest are new
 * edges, node property updates, new nodes and edge removes.
 */
export const EDGE_UPSERT_SHARES = Object.freeze({ readd: 0.4, newEdge: 0.3, nodeProperty: 0.2, newNode: 0.05, removeEdge: 0.05 });

type LiveEdge = { readonly from: string; readonly to: string; readonly label: string; readonly dots: string[] };

/** What a measured save does. */
export type EdgeUpsertOperation = 'readd' | 'new-edge' | 'node-property' | 'new-node' | 'remove-edge';

const OPERATIONS = new WeakMap<PatchEntry, EdgeUpsertOperation>();

/** The operation of a measured save of an edge-upsert history; null for a load patch or any other patch. */
export function edgeUpsertOperation(entry: PatchEntry): EdgeUpsertOperation | null {
  return OPERATIONS.get(entry) ?? null;
}

/**
 * The edge-upsert history: 4 writers load the EDGE_UPSERT_SHAPE (1,000 nodes
 * and 3,000 edges under 4 labels), 50 operations to a patch. Then `saves`
 * one-action patches follow, round robin over the writers, with the
 * EDGE_UPSERT_SHARES. A re-add adds a live edge again with a new dot of the
 * saving writer; a new-edge draw that lands on a live edge is labelled a
 * re-add. A remove observes every add-dot of the edge. A history yields its
 * patches once. Tests may load a smaller shape.
 */
export default class EdgeUpsertHistory {
  readonly #seed: number;
  readonly #saves: number;
  readonly #shape: Readonly<{ nodes: number; edges: number }>;
  readonly #mint = new PatchMint();
  readonly #nodes: string[] = [];
  readonly #edges = new Map<string, LiveEdge>();
  #used = false;

  constructor(seed: number, saves: number, shape: Readonly<{ nodes: number; edges: number }> = EDGE_UPSERT_SHAPE) {
    this.#seed = seed;
    this.#saves = saves;
    this.#shape = shape;
  }

  *patches(): Generator<PatchEntry> {
    if (this.#used) {
      throw new RangeError('An edge-upsert history yields its patches once');
    }
    this.#used = true;
    const picker = new SeededPicker(this.#seed);
    const load: Array<{ readonly writer: string; readonly op: PatchOp }> = [];
    for (let index = 0; index < this.#shape.nodes; index += 1) {
      const writer = itemAt(WRITERS, index % WRITERS.length);
      load.push({ writer, op: this.#node(writer) });
    }
    for (let index = 0; index < this.#shape.edges; index += 1) {
      const writer = itemAt(WRITERS, index % WRITERS.length);
      load.push({ writer, op: this.#edge(writer, picker.pick(this.#nodes), picker.pick(this.#nodes), picker.pick(LABELS)) });
    }
    for (const writer of WRITERS) {
      const ops = load.filter((item) => item.writer === writer).map((item) => item.op);
      for (let start = 0; start < ops.length; start += LOAD_OPS_PER_PATCH) {
        yield this.#mint.patch(writer, ops.slice(start, start + LOAD_OPS_PER_PATCH));
      }
    }
    for (let save = 0; save < this.#saves; save += 1) {
      const writer = itemAt(WRITERS, save % WRITERS.length);
      const saved = this.#save(writer, picker);
      const patch = this.#mint.patch(writer, saved.ops);
      OPERATIONS.set(patch, saved.operation);
      yield patch;
    }
  }

  #save(writer: string, picker: SeededPicker): { readonly operation: EdgeUpsertOperation; readonly ops: PatchOp[] } {
    const roll = picker.next();
    const shares = EDGE_UPSERT_SHARES;
    const live = [...this.#edges.values()];
    if (roll < shares.readd) {
      const edge = picker.pick(live);
      return { operation: 'readd', ops: [this.#edge(writer, edge.from, edge.to, edge.label)] };
    }
    if (roll < shares.readd + shares.newEdge) {
      const [from, to, label] = [picker.pick(this.#nodes), picker.pick(this.#nodes), picker.pick(LABELS)];
      // A drawn pair that is already live is labelled by what the write does: a re-add.
      const operation = this.#edges.has(EdgeUpsertHistory.#key(from, to, label)) ? 'readd' : 'new-edge';
      return { operation, ops: [this.#edge(writer, from, to, label)] };
    }
    if (roll < shares.readd + shares.newEdge + shares.nodeProperty) {
      return { operation: 'node-property', ops: [new NodePropSet(picker.pick(this.#nodes), 'status', `s${String(picker.nextInt(0, 1_000))}`)] };
    }
    if (roll < 1 - shares.removeEdge) {
      const from = picker.pick(this.#nodes);
      const node = this.#node(writer);
      return { operation: 'new-node', ops: [node, new NodePropSet(node.node, 'status', 'new'), this.#edge(writer, from, node.node, picker.pick(LABELS))] };
    }
    const edge = picker.pick(live);
    this.#edges.delete(EdgeUpsertHistory.#key(edge.from, edge.to, edge.label));
    return { operation: 'remove-edge', ops: [new EdgeRemove({ from: edge.from, to: edge.to, label: edge.label, observedDots: [...edge.dots] })] };
  }

  #node(writer: string): NodeAdd {
    const id = `node:${String(this.#nodes.length)}`;
    this.#nodes.push(id);
    return new NodeAdd(id, this.#mint.dot(writer));
  }

  /** An edge add with a new dot of `writer`; an edge already live keeps its earlier dots beside the new one. */
  #edge(writer: string, from: string, to: string, label: string): EdgeAdd {
    const dot = this.#mint.dot(writer);
    const key = EdgeUpsertHistory.#key(from, to, label);
    const edge = this.#edges.get(key) ?? { from, to, label, dots: [] };
    edge.dots.push(Dot.encode(dot));
    this.#edges.set(key, edge);
    return new EdgeAdd({ from, to, label, dot });
  }

  static #key(from: string, to: string, label: string): string {
    return `${from}\0${to}\0${label}`;
  }
}
