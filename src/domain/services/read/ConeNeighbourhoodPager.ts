import CompleteCoverage from '../../api/CompleteCoverage.ts';
import OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import { decodeEdgeKey } from '../KeyCodec.ts';
import ConeAdjacencyPage, { CONE_ADJACENCY_PAGE_SIZE } from '../cone/ConeAdjacencyPage.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import type ConeNodeRecord from '../cone/ConeNodeRecord.ts';
import ConePluralityReader from '../cone/ConePluralityReader.ts';
import ConeRecordKey, { type ConeDirection } from '../cone/ConeRecordKey.ts';
import { hydrateConeState } from '../cone/ConeStateHydration.ts';
import { edgeVisible } from '../state/StateSerializer.ts';
import ConeNeighbourhoodCursor from './ConeNeighbourhoodCursor.ts';
import ReadBudgetExhausted from './ReadBudgetExhausted.ts';
import type ReadMeter from './ReadMeter.ts';

/** How a page ends: at a cursor with more positions to read, at the end, or at the budget. */
export type NeighbourhoodPageEnd = ConeNeighbourhoodCursor | CompleteCoverage | ReadBudgetExhausted;

type Walk = {
  readonly node: ConeNodeRecord;
  readonly size: number;
  readonly meter: ReadMeter;
  emitted: number;
};

const NODE_RECORD = 1;
const ADJACENCY_PAGE_RECORD = 1;
const DIRECTIONS: readonly ConeDirection[] = ['out', 'in'];

/**
 * Pages through the edges around one node under one fixed basis (#1052). It walks the node's
 * adjacency in registration order, outgoing first, and reads each edge record and the other
 * endpoint's record only when it reaches that position, so a page costs what it reads and
 * never loads the whole neighbourhood. Each present edge is one `OpticEdgeReading`. A
 * self-loop is read once, as an outgoing edge.
 */
export default class ConeNeighbourhoodPager {
  readonly #cone: ConeLaneBasis;
  readonly #basis: ConeBasis;
  readonly #subject: string;

  constructor(scope: { readonly cone: ConeLaneBasis; readonly basis: ConeBasis; readonly subject: string }) {
    this.#cone = scope.cone;
    this.#basis = scope.basis;
    this.#subject = scope.subject;
    Object.freeze(this);
  }

  /** Emits at most `size` readings from `from`, charging each record it reads to `meter`. */
  async *page(from: ConeNeighbourhoodCursor, size: number, meter: ReadMeter): AsyncGenerator<OpticEdgeReading, NeighbourhoodPageEnd, undefined> {
    if (!meter.charge(NODE_RECORD)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    const node = await this.#cone.reader.node(this.#basis.root, this.#subject);
    if (!node.isAlive()) {
      // No edge of a node that is not alive is present.
      return CompleteCoverage.INSTANCE;
    }
    return yield* this.#directions({ node, size, meter, emitted: 0 }, from);
  }

  async *#directions(walk: Walk, from: ConeNeighbourhoodCursor): AsyncGenerator<OpticEdgeReading, NeighbourhoodPageEnd, undefined> {
    for (const direction of directionsFrom(from)) {
      const end = yield* this.#direction(walk, direction, from.direction === direction ? from.position : 0);
      if (end !== null) {
        return end;
      }
    }
    return CompleteCoverage.INSTANCE;
  }

  async *#direction(walk: Walk, direction: ConeDirection, start: number): AsyncGenerator<OpticEdgeReading, NeighbourhoodPageEnd | null, undefined> {
    const degree = walk.node.degree(direction);
    for (let index = ConeAdjacencyPage.pageOf(start); index * CONE_ADJACENCY_PAGE_SIZE < degree; index += 1) {
      if (!walk.meter.charge(ADJACENCY_PAGE_RECORD)) {
        return ReadBudgetExhausted.INSTANCE;
      }
      const page = await this.#cone.reader.adjacencyPage(this.#basis.root, this.#subject, { direction, index });
      const end = yield* this.#keys(walk, page, start);
      if (end !== null) {
        return end;
      }
    }
    return null;
  }

  async *#keys(walk: Walk, page: ConeAdjacencyPage, start: number): AsyncGenerator<OpticEdgeReading, NeighbourhoodPageEnd | null, undefined> {
    const skipped = Math.max(0, start - page.pageIndex * CONE_ADJACENCY_PAGE_SIZE);
    const first = page.pageIndex * CONE_ADJACENCY_PAGE_SIZE + skipped;
    for (const [offset, edgeKey] of page.edgeKeys.slice(skipped).entries()) {
      const position = first + offset;
      if (walk.emitted === walk.size) {
        return new ConeNeighbourhoodCursor(page.direction, position);
      }
      const reading = await this.#edge(walk, page.direction, edgeKey);
      if (reading instanceof ReadBudgetExhausted) {
        return reading;
      }
      if (reading !== null) {
        walk.emitted += 1;
        yield reading;
      }
    }
    return null;
  }

  /** The reading of one registered edge, null when it is not present or was already read. */
  async #edge(walk: Walk, direction: ConeDirection, edgeKey: string): Promise<OpticEdgeReading | ReadBudgetExhausted | null> {
    const { from, to } = decodeEdgeKey(edgeKey);
    if (direction === 'in' && from === to) {
      return null;
    }
    const other = direction === 'out' ? to : from;
    return await this.#visibleEdge(walk, edgeKey, other === this.#subject ? [] : [other]);
  }

  async #visibleEdge(walk: Walk, edgeKey: string, others: readonly string[]): Promise<OpticEdgeReading | ReadBudgetExhausted | null> {
    if (!walk.meter.charge(1 + others.length)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    const snapshot = await this.#cone.reader.records(this.#basis.root, [ConeRecordKey.forEdge(edgeKey), ...others.map((id) => ConeRecordKey.forNode(id))]);
    const edge = snapshot.edge(edgeKey);
    const state = hydrateConeState([walk.node, ...others.map((id) => snapshot.node(id))], [edge]);
    if (!edgeVisible(state, edgeKey)) {
      return null;
    }
    const lifecycle = ConePluralityReader.edge(edge);
    return new OpticEdgeReading({ ...decodeEdgeKey(edgeKey), present: true, plurality: lifecycle === null ? [] : [lifecycle] });
  }
}

function directionsFrom(cursor: ConeNeighbourhoodCursor): readonly ConeDirection[] {
  return DIRECTIONS.slice(DIRECTIONS.indexOf(cursor.direction));
}
