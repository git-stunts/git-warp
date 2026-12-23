import CompleteCoverage from '../../api/CompleteCoverage.ts';
import ConeRecordError from '../../errors/ConeRecordError.ts';
import type OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import type TraversalAperture from '../../api/TraversalAperture.ts';
import EdgePostingAddress from '../../retained/EdgePostingAddress.ts';
import EdgePostingList from '../../retained/EdgePostingList.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import { decodeEdgeKey } from '../KeyCodec.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import ConeEdgePostingWalk from '../cone/ConeEdgePostingWalk.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import type ConeNodeRecord from '../cone/ConeNodeRecord.ts';
import ConePluralityReader from '../cone/ConePluralityReader.ts';
import ConeRecordKey, { type ConeDirection } from '../cone/ConeRecordKey.ts';
import type ConeRecordSnapshot from '../cone/ConeRecordSnapshot.ts';
import { hydrateConeState } from '../cone/ConeStateHydration.ts';
import { edgeVisible } from '../state/StateSerializer.ts';
import PhysicalReadGuard, { type PhysicalReadGuardOptions } from './PhysicalReadGuard.ts';
import ReadBudgetStop from './ReadBudgetStop.ts';
import { valueByteLength } from './ReadingByteSize.ts';
import type ReadMeter from './ReadMeter.ts';
import ReadPager, { type PageEnd } from './ReadPager.ts';
import TraversalCursor from './TraversalCursor.ts';
import TraversalRule from './TraversalRule.ts';
import TraversalVisits, { type TraversalVisit } from './TraversalVisits.ts';

const ENTRY_RECORDS = 1;
const EDGE_RECORDS = 1;

type Scope = {
  readonly cone: Pick<ConeLaneBasis, 'reader' | 'directory'>;
  readonly basis: ConeBasis;
  readonly aperture: TraversalAperture;
  readonly guard?: PhysicalReadGuardOptions;
};

/** One page: its size, its two meters, and how far it is. */
type Page = {
  readonly size: number;
  readonly meter: ReadMeter;
  readonly guard: PhysicalReadGuard;
  readonly from: TraversalCursor;
  emitted: number;
};

/** One direction of one node's expansion, and the key of the last edge the session emitted there. */
type Walk = {
  readonly index: number;
  readonly node: ConeNodeRecord;
  readonly direction: ConeDirection;
  readonly rule: TraversalRule;
  after: string | null;
};

type Walked = AsyncGenerator<OpticEdgeReading, PageEnd<TraversalCursor> | null, undefined>;

/**
 * Pages through a bounded breadth-first traversal under one fixed basis (#1052 traversal
 * rulings 1 to 3; #1437 Dual-Meter accounting). It expands the nodes of its session's table in
 * order, the origin first at depth 0. For each direction of a node it reads the node's edge
 * posting lists in edge key order: the list of every label, or one list for each label of the
 * aperture, merged. It opens no list of another label, direction or node, so the records it
 * opens do not depend on adjacency outside the aperture.
 *
 * The page has two meters. The `ReadMeter` is what the observer sees: one record to keep the
 * origin, then, for each edge it emits, one record, one more if the edge's other end is kept for
 * expansion, and the canonical bytes of the reading. Records and bytes are charged together,
 * before the edge is emitted, or not at all. Nothing else is charged to it: not a posting record,
 * not an edge or node record, not an edge that is removed or whose other end is not alive. So
 * every charge is a function of the readings. The `PhysicalReadGuard` counts every cone record
 * the page asks for, and fails the page at its internal ceiling.
 *
 * After a page emits its full size it reads on, for no charge to the observer, to the next edge
 * it would emit: the page continues only if there is one.
 */
export default class ConeTraversalPager extends ReadPager<TraversalCursor> {
  readonly #scope: Scope;
  readonly #visits = new TraversalVisits();

  constructor(scope: Scope) {
    super();
    this.#scope = Object.freeze({ ...scope });
    Object.freeze(this);
  }

  /** Emits at most `size` readings from `from`, charging what the observer sees to `meter`. */
  async *page(from: TraversalCursor, size: number, meter: ReadMeter): AsyncGenerator<OpticEdgeReading, PageEnd<TraversalCursor>, undefined> {
    if (!this.#origin(meter)) {
      return new ReadBudgetStop(from);
    }
    const page: Page = { size, meter, from, guard: new PhysicalReadGuard(this.#scope.guard), emitted: 0 };
    for (let index = from.expanding, visit = this.#visits.at(index); visit !== null; index += 1, visit = this.#visits.at(index)) {
      const end = yield* this.#expand(page, visit, index);
      if (end !== null) {
        return end;
      }
    }
    return CompleteCoverage.INSTANCE;
  }

  /** Walks the directions of the node at `index`, from where the page started when it started inside this node. */
  async *#expand(page: Page, visit: TraversalVisit, index: number): Walked {
    const node = (await this.#records(page, [ConeRecordKey.forNode(visit.node)])).node(visit.node);
    if (!node.isAlive()) {
      // No edge of a node that is not alive is present.
      return null;
    }
    const rule = new TraversalRule({ aperture: this.#scope.aperture, visits: this.#visits, node: visit.node, depth: visit.depth, index });
    const resumed = resumedAt(page.from, index);
    for (const direction of directionsFrom(rule.walks, resumed.direction)) {
      const after = afterIn(resumed, direction);
      const end = yield* this.#direction(page, { index, node, direction, rule, after });
      if (end !== null) {
        return end;
      }
    }
    return null;
  }

  async *#direction(page: Page, walk: Walk): Walked {
    for await (const edgeKey of this.#edgeKeys(page, walk)) {
      const reading = await this.#reading(page, walk, edgeKey);
      if (reading === null) {
        continue;
      }
      const position = new TraversalCursor({ expanding: walk.index, direction: walk.direction, afterEdgeKey: walk.after });
      if (page.emitted === page.size) {
        return position;
      }
      if (!page.meter.chargeReading(EDGE_RECORDS + walk.rule.retains(reading), readingBytes(reading))) {
        return new ReadBudgetStop(position);
      }
      walk.rule.reached(reading);
      page.emitted += 1;
      walk.after = edgeKey;
      yield reading;
    }
    return null;
  }

  /** The keys of the live edges of this direction that the aperture's labels admit, in edge key order, after the walk's position. */
  #edgeKeys(page: Page, walk: Walk): AsyncGenerator<string, void, undefined> {
    const labels = this.#scope.aperture.labels.labels ?? [null];
    const postings = new ConeEdgePostingWalk(async (keys) => await this.#records(page, keys));
    return inKeyOrder(labels.map((label) => {
      const list = new EdgePostingList({ direction: walk.direction, subject: walk.node.nodeId, label });
      return postings.live(EdgePostingAddress.root(list, this.#scope.cone.directory), walk.after);
    }));
  }

  /** The reading of one listed edge, null when the rule skips it or it is not present. */
  async #reading(page: Page, walk: Walk, edgeKey: string): Promise<OpticEdgeReading | null> {
    const ends = decodeEdgeKey(edgeKey);
    if (!walk.rule.reads(walk.direction, ends)) {
      return null;
    }
    const others = otherEnds(walk, ends);
    const records = await this.#records(page, [ConeRecordKey.forEdge(edgeKey), ...others.map((id) => ConeRecordKey.forNode(id))]);
    const edge = records.edge(edgeKey);
    if (!edge.isAlive()) {
      throw new ConeRecordError('An edge posting list marks an edge live whose record is not alive', { code: 'E_CONE_RECORD_CORRUPT' });
    }
    if (!edgeVisible(hydrateConeState([walk.node, ...others.map((id) => records.node(id))], [edge]), edgeKey)) {
      return null;
    }
    const lifecycle = ConePluralityReader.edge(edge);
    return walk.rule.reading(ends, lifecycle === null ? [] : [lifecycle]);
  }

  /** Reads cone records at the session's basis. The guard counts them first: no read escapes it. */
  async #records(page: Page, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    page.guard.admit(keys.length);
    return await this.#scope.cone.reader.records(this.#scope.basis.root, keys);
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

/** The canonical bytes of an edge reading: its ends, label, depth and presence. */
function readingBytes(reading: OpticEdgeReading): number {
  return valueByteLength({ from: reading.from, to: reading.to, label: reading.label, depth: reading.depth ?? 0, present: reading.present });
}

/** Where the page starts inside the node at `index`: its cursor when it names that node, the node's start otherwise. */
function resumedAt(from: TraversalCursor, index: number): TraversalCursor {
  return index === from.expanding ? from : TraversalCursor.START;
}

/** The key of the last edge the session emitted in `direction` of the node the page starts in; null to read the direction from its first edge. */
function afterIn(resumed: TraversalCursor, direction: ConeDirection): string | null {
  return direction === resumed.direction ? resumed.afterEdgeKey : null;
}

/** The directions of a node's expansion from `resumed` on; all of them when the page did not start inside the node. */
function directionsFrom(walks: readonly ConeDirection[], resumed: ConeDirection | null): readonly ConeDirection[] {
  return resumed === null ? walks : walks.slice(walks.indexOf(resumed));
}

/** The other endpoint of an edge of the walked node, whose record decides whether the edge is present; none for a self-loop. */
function otherEnds(walk: Walk, ends: { readonly from: string; readonly to: string }): readonly string[] {
  const other = walk.direction === 'out' ? ends.to : ends.from;
  return other === walk.node.nodeId ? [] : [other];
}

/** Merges streams of edge keys, each in edge key order, into one stream in that order. A stream is opened when the merge starts. */
async function* inKeyOrder(streams: readonly AsyncGenerator<string, void, undefined>[]): AsyncGenerator<string, void, undefined> {
  const heads: { readonly keys: AsyncGenerator<string, void, undefined>; next: IteratorResult<string, void> }[] = [];
  for (const keys of streams) {
    heads.push({ keys, next: await keys.next() });
  }
  for (;;) {
    const [least] = heads.filter((head) => head.next.done !== true).sort((left, right) => compareStrings(String(left.next.value), String(right.next.value)));
    if (least === undefined || least.next.done === true) {
      return;
    }
    yield least.next.value;
    least.next = await least.keys.next();
  }
}
