import CompleteCoverage from '../../api/CompleteCoverage.ts';
import type OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import type TraversalAperture from '../../api/TraversalAperture.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import ConeNeighbourhoodCursor from './ConeNeighbourhoodCursor.ts';
import ConeNeighbourhoodPager from './ConeNeighbourhoodPager.ts';
import ReadBudgetStop from './ReadBudgetStop.ts';
import type ReadMeter from './ReadMeter.ts';
import ReadPager, { type PageEnd } from './ReadPager.ts';
import TraversalCursor from './TraversalCursor.ts';
import TraversalRule from './TraversalRule.ts';
import TraversalVisits, { type TraversalVisit } from './TraversalVisits.ts';

const ENTRY_RECORDS = 1;

type Scope = { readonly cone: ConeLaneBasis; readonly basis: ConeBasis; readonly aperture: TraversalAperture };

/** One node's expansion within a page: the node, its place in expansion order, where the page started, and how many readings it has room for. */
type Expansion = {
  readonly visit: TraversalVisit;
  readonly index: number;
  readonly from: TraversalCursor;
  readonly room: number;
  readonly meter: ReadMeter;
};

/** What one node's expansion emitted, and where the page ends, or null when the page goes on. */
type Expanded = { readonly emitted: number; readonly end: PageEnd<TraversalCursor> | null };

/** Where a page ends after the node at `index`: inside it, at a record limit or a full page, or nowhere yet. */
function ended(end: PageEnd<ConeNeighbourhoodCursor>, index: number): PageEnd<TraversalCursor> | null {
  if (ReadBudgetStop.stopped(end)) {
    return new ReadBudgetStop(new TraversalCursor({ expanding: index, within: end.resume }));
  }
  return end instanceof ConeNeighbourhoodCursor ? new TraversalCursor({ expanding: index, within: end }) : null;
}

/**
 * Pages through a bounded breadth-first traversal under one fixed basis (#1052, traversal
 * rulings 1 to 3). It expands the nodes of its session's table in order, the origin first at
 * depth 0, and walks each node's neighbourhood with a `TraversalRule`, one neighbour at a time,
 * so it never collects a neighbourhood, a level or the reachable graph. Each node enters the
 * table once, so it is expanded once; the table lives as long as the session, so pages share
 * it, and each entry costs the session one record. A node at `maxDepth` is not expanded, so
 * the walk ends when the table has no node left, on cycles, self-loops and converging paths too.
 */
export default class ConeTraversalPager extends ReadPager<TraversalCursor> {
  readonly #scope: Scope;
  readonly #visits = new TraversalVisits();

  constructor(scope: Scope) {
    super();
    this.#scope = Object.freeze({ ...scope });
    Object.freeze(this);
  }

  /** Emits at most `size` readings from `from`, charging each record it reads, and each node it keeps, to `meter`. */
  async *page(from: TraversalCursor, size: number, meter: ReadMeter): AsyncGenerator<OpticEdgeReading, PageEnd<TraversalCursor>, undefined> {
    if (!this.#origin(meter)) {
      return new ReadBudgetStop(from);
    }
    let emitted = 0;
    for (let index = from.expanding, visit = this.#visits.at(index); visit !== null; index += 1, visit = this.#visits.at(index)) {
      if (emitted === size) {
        return new TraversalCursor({ expanding: index, within: null });
      }
      const expanded = yield* this.#expand({ visit, index, from, room: size - emitted, meter });
      emitted += expanded.emitted;
      if (expanded.end !== null) {
        return expanded.end;
      }
    }
    return CompleteCoverage.INSTANCE;
  }

  /**
   * Walks the neighbourhood of the node at `index`, from where the page started when the page
   * started inside it, otherwise from its start, emitting at
   * most `room` readings. Returns how many it emitted, and where the page ends, or null when the
   * node is finished and the page goes on to the next one.
   */
  async *#expand(step: Expansion): AsyncGenerator<OpticEdgeReading, Expanded, undefined> {
    const { visit, index, meter } = step;
    const rule = new TraversalRule({ aperture: this.#scope.aperture, visits: this.#visits, node: visit.node, depth: visit.depth, index });
    const pager = new ConeNeighbourhoodPager({ cone: this.#scope.cone, basis: this.#scope.basis, subject: visit.node, rule });
    const within = index === step.from.expanding ? step.from.within : null;
    const readings = pager.page(within ?? rule.start(), step.room, meter);
    let emitted = 0;
    let next = await readings.next();
    while (next.done !== true) {
      emitted += 1;
      yield next.value;
      next = await readings.next();
    }
    return { emitted, end: ended(next.value, index) };
  }

  /**
   * Keeps the origin at depth 0 on the session's first page, for one record. A traversal of
   * depth 0 expands nothing, so it keeps nothing. False when the record is not left.
   */
  #origin(meter: ReadMeter): boolean {
    if (this.#visits.size > 0 || this.#scope.aperture.maxDepth === 0) {
      return true;
    }
    if (!meter.charge(ENTRY_RECORDS)) {
      return false;
    }
    this.#visits.add(this.#scope.aperture.origin, 0);
    return true;
  }
}
