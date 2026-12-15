import CompleteCoverage from '../../api/CompleteCoverage.ts';
import type OpticEdgeReading from '../../api/OpticEdgeReading.ts';
import type OrdinalAddressPage from '../../retained/OrdinalAddressPage.ts';
import SelectionIndex from '../../retained/SelectionIndex.ts';
import { compareStrings } from '../../utils/StringComparison.ts';
import { decodeEdgeKey } from '../KeyCodec.ts';
import type ConeBasis from '../cone/ConeBasis.ts';
import type ConeEdgeRecord from '../cone/ConeEdgeRecord.ts';
import type ConeLaneBasis from '../cone/ConeLaneBasis.ts';
import type ConeNodeRecord from '../cone/ConeNodeRecord.ts';
import ConePluralityReader from '../cone/ConePluralityReader.ts';
import ConeRecordKey, { type ConeDirection } from '../cone/ConeRecordKey.ts';
import ConeSelectionMembership from '../cone/ConeSelectionMembership.ts';
import { hydrateConeState } from '../cone/ConeStateHydration.ts';
import { edgeVisible } from '../state/StateSerializer.ts';
import ConeAdjacencyMembers, { type ConeAdjacencyMember } from './ConeAdjacencyMembers.ts';
import ConeNeighbourhoodCursor from './ConeNeighbourhoodCursor.ts';
import type NeighbourhoodRule from './NeighbourhoodRule.ts';
import ReadBudgetExhausted from './ReadBudgetExhausted.ts';
import ReadBudgetStop from './ReadBudgetStop.ts';
import type ReadMeter from './ReadMeter.ts';
import ReadPager, { type PageEnd } from './ReadPager.ts';

/** How a page ends: at a cursor with more positions to read, at the end, or at its record limit. */
export type NeighbourhoodPageEnd = PageEnd<ConeNeighbourhoodCursor>;

type Walk = {
  readonly node: ConeNodeRecord;
  readonly size: number;
  readonly meter: ReadMeter;
  /** The address pages this page opened, shared by both directions. */
  readonly addresses: Map<string, OrdinalAddressPage>;
  emitted: number;
  /** Where a later page resumes if a record limit stops this one: after the last edge position this page finished. */
  resume: ConeNeighbourhoodCursor;
};

/** One edge a member names, in the direction being walked. */
type Candidate = { readonly direction: ConeDirection; readonly member: ConeAdjacencyMember; readonly edgeKey: string };

type ReadingGenerator = AsyncGenerator<OpticEdgeReading, NeighbourhoodPageEnd | null, undefined>;

const ONE_RECORD = 1;

/**
 * Pages through the edges around one node under one fixed basis (#1052, on the #816 S2
 * selection plane). It walks the node's adjacency indexes in the order its rule names (for
 * edgesAround, `out` and then `in`), member by member in ordinal order (by writer, then
 * counter), and opens each directory node, block, address page, edge record and other
 * endpoint's record only when it reaches it, so a page costs what it reads and never loads the
 * whole neighbourhood. The rule decides from an edge's key whether the walk reads the edge record. An edge added by several writers has one member per writer; it is emitted once, at
 * its first member. Each present edge is one `OpticEdgeReading`.
 */
export default class ConeNeighbourhoodPager extends ReadPager<ConeNeighbourhoodCursor> {
  readonly #cone: Pick<ConeLaneBasis, 'reader' | 'directory'>;
  readonly #basis: ConeBasis;
  readonly #subject: string;
  readonly #rule: NeighbourhoodRule;

  constructor(scope: { readonly cone: Pick<ConeLaneBasis, 'reader' | 'directory'>; readonly basis: ConeBasis; readonly subject: string; readonly rule: NeighbourhoodRule }) {
    super();
    this.#cone = scope.cone;
    this.#basis = scope.basis;
    this.#subject = scope.subject;
    this.#rule = scope.rule;
    Object.freeze(this);
  }

  /** Emits at most `size` readings from `from`, charging each record it reads to `meter`. */
  async *page(from: ConeNeighbourhoodCursor, size: number, meter: ReadMeter): AsyncGenerator<OpticEdgeReading, NeighbourhoodPageEnd, undefined> {
    if (!meter.charge(ONE_RECORD)) {
      return new ReadBudgetStop(from);
    }
    const node = await this.#cone.reader.node(this.#basis.root, this.#subject);
    if (!node.isAlive()) {
      // No edge of a node that is not alive is present.
      return CompleteCoverage.INSTANCE;
    }
    return yield* this.#directions({ node, size, meter, addresses: new Map(), emitted: 0, resume: from }, from);
  }

  async *#directions(walk: Walk, from: ConeNeighbourhoodCursor): AsyncGenerator<OpticEdgeReading, NeighbourhoodPageEnd, undefined> {
    const { walks } = this.#rule;
    for (const direction of walks.slice(walks.indexOf(from.direction))) {
      const start = from.direction === direction ? from : ConeNeighbourhoodCursor.startOf(direction);
      // A direction is reached only after the one before it is finished.
      walk.resume = start;
      const end = yield* this.#direction(walk, start);
      if (end !== null) {
        return end;
      }
    }
    return CompleteCoverage.INSTANCE;
  }

  async *#direction(walk: Walk, from: ConeNeighbourhoodCursor): ReadingGenerator {
    const index = SelectionIndex.adjacency(from.direction, this.#subject);
    const members = new ConeAdjacencyMembers({ cone: this.#cone, basis: this.#basis, index, meter: walk.meter, addresses: walk.addresses }).from(from);
    let next = await members.next();
    while (next.done !== true) {
      const end = yield* this.#owners(walk, from.direction, next.value);
      if (end !== null) {
        return end;
      }
      next = await members.next();
    }
    return next.value instanceof ReadBudgetExhausted ? new ReadBudgetStop(walk.resume) : null;
  }

  async *#owners(walk: Walk, direction: ConeDirection, member: ConeAdjacencyMember): ReadingGenerator {
    for (const [offset, edgeKey] of member.owners.slice(member.first).entries()) {
      const owner = member.first + offset;
      if (walk.emitted === walk.size) {
        return new ConeNeighbourhoodCursor({ direction, path: member.path, member: member.ordinal, owner });
      }
      const reading = await this.#edge(walk, { direction, member, edgeKey });
      if (reading instanceof ReadBudgetExhausted) {
        return new ReadBudgetStop(walk.resume);
      }
      // This position is finished: a later page resumes at the next one.
      walk.resume = new ConeNeighbourhoodCursor({ direction, path: member.path, member: member.ordinal, owner: owner + 1 });
      if (reading !== null) {
        this.#rule.reached(reading);
        walk.emitted += 1;
        yield reading;
      }
    }
    return null;
  }

  /** The reading of one named edge, null when the rule skips it, it is not present, or it is emitted at another member. */
  async #edge(walk: Walk, candidate: Candidate): Promise<OpticEdgeReading | ReadBudgetExhausted | null> {
    if (!this.#rule.reads(candidate.direction, decodeEdgeKey(candidate.edgeKey))) {
      return null;
    }
    if (!walk.meter.charge(ONE_RECORD)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    const index = SelectionIndex.adjacency(candidate.direction, this.#subject);
    const records = await this.#cone.reader.records(this.#basis.root, [ConeRecordKey.forEdge(candidate.edgeKey)]);
    const edge = ConeSelectionMembership.requireEdge(records, candidate.edgeKey, index);
    if (!firstMember(edge, candidate.member) || !edge.isAlive()) {
      return null;
    }
    return await this.#visibleEdge(walk, edge, this.#others(candidate));
  }

  /** The other endpoint, whose record decides the edge's liveness; none for a self-loop. */
  #others(candidate: Candidate): readonly string[] {
    const { from, to } = decodeEdgeKey(candidate.edgeKey);
    const other = candidate.direction === 'out' ? to : from;
    return other === this.#subject ? [] : [other];
  }

  async #visibleEdge(walk: Walk, edge: ConeEdgeRecord, others: readonly string[]): Promise<OpticEdgeReading | ReadBudgetExhausted | null> {
    if (!walk.meter.charge(others.length)) {
      return ReadBudgetExhausted.INSTANCE;
    }
    const snapshot = await this.#cone.reader.records(this.#basis.root, others.map((id) => ConeRecordKey.forNode(id)));
    const state = hydrateConeState([walk.node, ...others.map((id) => snapshot.node(id))], [edge]);
    if (!edgeVisible(state, edge.edgeKey)) {
      return null;
    }
    const lifecycle = ConePluralityReader.edge(edge);
    const reading = this.#rule.reading(decodeEdgeKey(edge.edgeKey), lifecycle === null ? [] : [lifecycle]);
    // What keeping the edge's other end costs is charged before the edge is emitted.
    return walk.meter.charge(this.#rule.retains(reading)) ? reading : ReadBudgetExhausted.INSTANCE;
  }
}

/**
 * True when `member` is the edge's first member in walk order: its least representative by
 * writer. An edge keeps one representative per writer, so the writer alone orders them. Each
 * representative is a member of both endpoints' indexes, so this emits a multi-writer edge
 * exactly once.
 */
function firstMember(edge: ConeEdgeRecord, member: ConeAdjacencyMember): boolean {
  const [first] = [...edge.representatives()].sort((left, right) => compareStrings(left.writerId, right.writerId));
  return first !== undefined && first.writerId === member.ordinal.writerId && first.counter === member.ordinal.counter;
}
