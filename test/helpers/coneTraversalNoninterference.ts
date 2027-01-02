import { expect } from 'vitest';
import CompletedObservationReceipt from '../../src/domain/api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../src/domain/api/ContinuedCoverage.ts';
import ObserverIdentity from '../../src/domain/api/ObserverIdentity.ts';
import type OpticReceipt from '../../src/domain/api/OpticReceipt.ts';
import type PageContinuation from '../../src/domain/api/PageContinuation.ts';
import PageSize from '../../src/domain/api/PageSize.ts';
import Purpose from '../../src/domain/api/Purpose.ts';
import ReadBudget from '../../src/domain/api/ReadBudget.ts';
import TraversalAperture from '../../src/domain/api/TraversalAperture.ts';
import TraversalDirection from '../../src/domain/api/TraversalDirection.ts';
import TraversalQuestion from '../../src/domain/api/TraversalQuestion.ts';
import WarpAccessDenied from '../../src/domain/api/WarpAccessDenied.ts';
import WarpTraversalReadGrant from '../../src/domain/api/WarpTraversalReadGrant.ts';
import { Dot } from '../../src/domain/crdt/Dot.ts';
import ConeBasis from '../../src/domain/services/cone/ConeBasis.ts';
import ConeLaneBasis from '../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReadExecutor from '../../src/domain/services/read/ConeReadExecutor.ts';
import ConeTraversalPager from '../../src/domain/services/read/ConeTraversalPager.ts';
import ReadMeter from '../../src/domain/services/read/ReadMeter.ts';
import TraversalCursor from '../../src/domain/services/read/TraversalCursor.ts';
import EdgeAdd from '../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../src/domain/types/ops/NodeAdd.ts';
import type { PatchOp } from '../../src/domain/types/ops/unions.ts';
import WarpAccessPort from '../../src/ports/WarpAccessPort.ts';
import { captureMemoryConeBasis } from './captureMemoryConeBasis.ts';
import InMemoryConeRecordStore from './InMemoryConeRecordStore.ts';
import MemoryConeFeed from './MemoryConeFeed.ts';
import { edgeReadingOf } from './opticAnswers.ts';

/**
 * #1437 acceptance: for each enabled traversal mode, two graphs that differ only in adjacency
 * outside the aperture give the same public trace, on first and resumed pages, at budgets
 * around exhaustion. Oracle: the trace of the graph with no hidden edge. The trace is every
 * page's readings, status, cause, coverage kind, charges, aggregate and whether it continues.
 */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);
const GRAPH = 'graph';
export const AMPLE = 1_000_000;
/** One hidden edge, one bucket of 32 and one more, and enough to fork a posting list and a selection directory. */
const HIDDEN_COUNTS = [1, 33, 300] as const;
const SCHEDULES = ['distinct', 'interleaved'] as const;
type Schedule = typeof SCHEDULES[number];
type Edge = readonly [from: string, to: string, label: string];

export type Mode = {
  readonly name: string;
  readonly aperture: TraversalAperture;
  /** The edges of the graph that every paired graph holds. */
  readonly base: readonly Edge[];
  /** The readings of a complete traversal, in order, as `from>to:label@depth`. */
  readonly readings: readonly string[];
  /** A hidden edge: outside the aperture's labels, directions or depth. */
  readonly hidden: (index: number) => Edge;
};

export const out = (bounds: { maxDepth: number; direction?: TraversalDirection; labels?: readonly string[] }): TraversalAperture =>
  TraversalAperture.of({ origin: 'a', ...bounds });

export const MODES: readonly Mode[] = [
  {
    name: 'label-filtered out, hidden edges of other labels at the origin',
    aperture: out({ maxDepth: 1, direction: TraversalDirection.OUT, labels: ['links'] }),
    base: [['a', 'b', 'links'], ['a', 'c', 'links']],
    readings: ['a>b:links@1', 'a>c:links@1'],
    hidden: (index) => ['a', `h${String(index)}`, `secret-${String(index % 3)}`],
  },
  {
    name: 'label-filtered both, two labels, hidden edges of other labels in both directions',
    aperture: out({ maxDepth: 1, direction: TraversalDirection.BOTH, labels: ['links', 'cites'] }),
    base: [['a', 'b', 'links'], ['a', 'b', 'cites'], ['c', 'a', 'links'], ['a', 'c', 'cites']],
    readings: ['a>b:cites@1', 'a>b:links@1', 'a>c:cites@1', 'c>a:links@1'],
    hidden: (index) => (index % 2 === 0 ? ['a', `h${String(index)}`, 'secret'] : [`h${String(index)}`, 'a', 'secret']),
  },
  {
    name: 'every label out, hidden incoming edges at the origin',
    aperture: out({ maxDepth: 1, direction: TraversalDirection.OUT }),
    base: [['a', 'b', 'links'], ['a', 'c', 'cites']],
    readings: ['a>b:links@1', 'a>c:cites@1'],
    hidden: (index) => [`h${String(index)}`, 'a', 'links'],
  },
  {
    name: 'every label in, hidden outgoing edges at the origin',
    aperture: out({ maxDepth: 1, direction: TraversalDirection.IN }),
    base: [['b', 'a', 'links'], ['c', 'a', 'links']],
    readings: ['b>a:links@1', 'c>a:links@1'],
    hidden: (index) => ['a', `h${String(index)}`, 'links'],
  },
  {
    name: 'every label both, hidden edges one step past the depth',
    aperture: out({ maxDepth: 1, direction: TraversalDirection.BOTH }),
    base: [['a', 'b', 'links'], ['c', 'a', 'links']],
    readings: ['a>b:links@1', 'c>a:links@1'],
    hidden: (index) => (index % 2 === 0 ? ['b', `h${String(index)}`, 'links'] : [`h${String(index)}`, 'c', 'links']),
  },
  {
    name: 'two hops out with a self-loop, a cycle and converging paths, hidden edges past the depth and against the direction',
    aperture: out({ maxDepth: 2, direction: TraversalDirection.OUT }),
    base: [['a', 'a', 'links'], ['a', 'b', 'links'], ['a', 'c', 'links'], ['b', 'a', 'links'], ['b', 'd', 'links'], ['c', 'd', 'links'], ['d', 'e', 'links']],
    readings: ['a>a:links@1', 'a>b:links@1', 'a>c:links@1', 'b>a:links@2', 'b>d:links@2', 'c>d:links@2'],
    hidden: (index) => (index % 2 === 0 ? ['d', `h${String(index)}`, 'links'] : [`h${String(index)}`, 'b', 'links']),
  },
  {
    name: 'three hops both with one label, hidden edges of another label on every node',
    aperture: out({ maxDepth: 3, direction: TraversalDirection.BOTH, labels: ['links'] }),
    base: [['a', 'b', 'links'], ['c', 'b', 'links'], ['c', 'd', 'links'], ['d', 'a', 'links'], ['d', 'e', 'links']],
    readings: ['a>b:links@1', 'd>a:links@1', 'c>b:links@2', 'd>e:links@2', 'c>d:links@2'],
    hidden: (index) => [['a', 'b', 'c', 'd'][index % 4] ?? 'a', `h${String(index)}`, 'secret'],
  },
];

export type Fixture = { readonly store: InMemoryConeRecordStore; readonly feed: MemoryConeFeed; readonly lane: ConeLaneBasis };

/** The mode's graph with `hidden` hidden edges, written after the base edges by other writers, or between them by the same writer. */
export function fixture(mode: Mode, hidden: number, schedule: Schedule): Fixture {
  const feed = new MemoryConeFeed(GRAPH);
  const counters = new Map<string, number>();
  const dot = (writer: string): Dot => {
    const counter = (counters.get(writer) ?? 0) + 1;
    counters.set(writer, counter);
    return new Dot(writer, counter);
  };
  const add = (writer: string, [from, to, label]: Edge): PatchOp => new EdgeAdd({ from, to, label, dot: dot(writer) });
  const hiddenEdges = Array.from({ length: hidden }, (_unused, index) => mode.hidden(index));
  const nodes = [...new Set([...mode.base, ...hiddenEdges].flatMap(([from, to]) => [from, to]))];
  const ops: PatchOp[] = nodes.map((node) => new NodeAdd(node, dot('alice')));
  const [first, ...rest] = mode.base;
  if (first !== undefined) {
    ops.push(add('alice', first));
  }
  if (schedule === 'interleaved') {
    ops.push(...hiddenEdges.map((edge) => add('alice', edge)));
  }
  ops.push(...rest.map((edge) => add('alice', edge)));
  feed.append('alice', ops);
  if (schedule === 'distinct') {
    for (let writer = 0; writer < Math.min(hidden, 40); writer += 1) {
      const name = `w${String(writer).padStart(2, '0')}`;
      feed.append(name, hiddenEdges.filter((_edge, index) => index % 40 === writer).map((edge) => add(name, edge)));
    }
  }
  const store = new InMemoryConeRecordStore();
  return { store, feed, lane: ConeLaneBasis.ofLane({ lane: GRAPH, store, feed }) };
}

/** Grants the asked aperture with the next record limit of `records`; the last one repeats. */
class Access extends WarpAccessPort {
  pages = 0;
  readonly #records: readonly number[];
  readonly #bytes: number;

  /** `grant`: the labels every grant is restricted to; undefined for a grant of every label. */
  readonly #grant: readonly string[] | undefined;

  constructor(records: readonly number[], bytes = AMPLE, grant?: readonly string[]) {
    super();
    this.#records = records;
    this.#bytes = bytes;
    this.#grant = grant;
  }

  override authorizeRead(request: Parameters<WarpAccessPort['authorizeRead']>[0]): Promise<WarpTraversalReadGrant | WarpAccessDenied> {
    const records = this.#records[Math.min(this.pages, this.#records.length - 1)] ?? 1;
    this.pages += 1;
    if (request.aperture === null) {
      return Promise.resolve(new WarpAccessDenied('no aperture'));
    }
    // By default the grant authorizes every label, and a label filter is the request's.
    const { origin, maxDepth, direction } = request.aperture;
    return Promise.resolve(new WarpTraversalReadGrant({
      authority: 'reader', budget: ReadBudget.of({ records, bytes: this.#bytes, work: 1 }), aperture: TraversalAperture.of({ origin, maxDepth, direction, ...(this.#grant === undefined ? {} : { labels: this.#grant }) }),
    }));
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read only'));
  }
}

export type Run = { readonly records: readonly number[]; readonly bytes?: number; readonly size: number; readonly guard?: number; readonly grant?: readonly string[] };

function continuationOf(receipt: OpticReceipt): PageContinuation | null {
  return receipt instanceof CompletedObservationReceipt && receipt.coverage instanceof ContinuedCoverage ? receipt.coverage.continuation : null;
}

type TraversalPage = {
  readonly readings: readonly string[];
  readonly status: OpticReceipt['status'];
  readonly cause: OpticReceipt['cause'];
  readonly coverage: string | null;
  readonly records: number;
  readonly bytes: number;
  readonly aggregate: Pick<OpticReceipt['aggregate'], 'pages' | 'records' | 'bytes'>;
  readonly continues: boolean;
};

/** The public trace of one traversal session: every page, to the page that does not continue. */
export async function trace({ store, feed, lane }: Fixture, mode: Mode, run: Run): Promise<readonly TraversalPage[]> {
  const access = new Access(run.records, run.bytes, run.grant);
  const executor = new ConeReadExecutor({
    graph: GRAPH, access, cone: async () => await Promise.resolve(lane),
    captureTraversal: async () => await captureMemoryConeBasis(GRAPH, store, feed),
    ...(run.guard === undefined ? {} : { traversalGuard: { maxPhysicalRecords: run.guard } }),
  });
  const asked = new TraversalQuestion(mode.aperture, PageSize.of(run.size));
  const pages: TraversalPage[] = [];
  let continuation: PageContinuation | null = null;
  do {
    const observation = await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: asked, continuation });
    const readings: string[] = [];
    for await (const reading of observation) {
      const edge = edgeReadingOf(reading);
      readings.push(`${edge.from}>${edge.to}:${edge.label}@${String(edge.depth)}`);
    }
    const receipt = await observation.receipt;
    continuation = continuationOf(receipt);
    pages.push({
      readings, status: receipt.status, cause: receipt.cause,
      coverage: receipt instanceof CompletedObservationReceipt ? receipt.coverage.constructor.name : null,
      records: receipt.records, bytes: receipt.bytes, aggregate: { ...receipt.aggregate }, continues: continuation !== null,
    });
  } while (continuation !== null && pages.length < 50);
  return pages;
}

export const readingsOf = (pages: readonly TraversalPage[]): string[] => pages.flatMap((page) => page.readings);

export function last(pages: readonly TraversalPage[]): TraversalPage {
  const page = pages.at(-1);
  if (page === undefined) throw new Error('A traversal must produce a receipt even for an empty result');
  return page;
}

/** What a complete traversal of the mode's own graph costs the observer. */
export async function completionCost(mode: Mode): Promise<{ readonly records: number; readonly bytes: number }> {
  const pages = await trace(fixture(mode, 0, 'distinct'), mode, { records: [AMPLE], size: 100 });
  expect(pages).toHaveLength(1);
  expect(pages[0]).toMatchObject({ readings: mode.readings, status: 'completed', coverage: 'CompleteCoverage', continues: false });
  const { records, bytes } = last(pages);
  return { records, bytes };
}

/** The records a session has charged when it has emitted the first `emitted` readings: the origin, the readings and the nodes they keep. */
export async function prefixRecords(mode: Mode, emitted: number): Promise<number> {
  if (emitted === 0) {
    return 1;
  }
  const pages = await trace(fixture(mode, 0, 'distinct'), mode, { records: [AMPLE], size: emitted });
  const [first] = pages;
  if (first === undefined) throw new Error('The traversal prefix needs a first page');
  return first.records;
}

/** The cone records one unbounded page asks its store for, counted by the store. */
export async function physicalReads({ store, lane }: Fixture, mode: Mode): Promise<number> {
  const basis = await lane.advance();
  if (!(basis instanceof ConeBasis)) {
    throw new TypeError('expected an open basis');
  }
  const before = store.recordReads;
  const pager = new ConeTraversalPager({ cone: lane, basis, aperture: mode.aperture });
  const readings: string[] = [];
  for await (const reading of pager.page(TraversalCursor.START, 1_000, new ReadMeter(AMPLE, AMPLE))) {
    readings.push(`${reading.from}>${reading.to}:${reading.label}@${String(reading.depth)}`);
  }
  expect(readings).toEqual(mode.readings);
  return store.recordReads - before;
}

/** The graphs of `mode` that differ from its own graph only in the hidden edges. */
export function pairedFixtures(mode: Mode): Fixture[] {
  return SCHEDULES.flatMap((schedule) => HIDDEN_COUNTS.map((hidden) => fixture(mode, hidden, schedule)));
}
