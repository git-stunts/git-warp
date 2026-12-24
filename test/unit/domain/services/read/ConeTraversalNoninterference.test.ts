import { describe, expect, it } from 'vitest';
import CompletedObservationReceipt from '../../../../../src/domain/api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../../../../src/domain/api/ContinuedCoverage.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticReceipt from '../../../../../src/domain/api/OpticReceipt.ts';
import type PageContinuation from '../../../../../src/domain/api/PageContinuation.ts';
import PageSize from '../../../../../src/domain/api/PageSize.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import TraversalAperture from '../../../../../src/domain/api/TraversalAperture.ts';
import TraversalDirection from '../../../../../src/domain/api/TraversalDirection.ts';
import TraversalQuestion from '../../../../../src/domain/api/TraversalQuestion.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpTraversalReadGrant from '../../../../../src/domain/api/WarpTraversalReadGrant.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import ConeTraversalPager from '../../../../../src/domain/services/read/ConeTraversalPager.ts';
import ReadMeter from '../../../../../src/domain/services/read/ReadMeter.ts';
import TraversalCursor from '../../../../../src/domain/services/read/TraversalCursor.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { captureMemoryConeBasis } from '../../../../helpers/captureMemoryConeBasis.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { edgeReadingOf } from '../../../../helpers/opticAnswers.ts';

/**
 * #1437 acceptance: for each enabled traversal mode, two graphs that differ only in adjacency
 * outside the aperture give the same public trace, on first and resumed pages, at budgets
 * around exhaustion. Oracle: the trace of the graph with no hidden edge. The trace is every
 * page's readings, status, cause, coverage kind, charges, aggregate and whether it continues.
 */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);
const GRAPH = 'graph';
const AMPLE = 1_000_000;
/** One hidden edge, one bucket of 32 and one more, and enough to fork a posting list and a selection directory. */
const HIDDEN_COUNTS = [1, 33, 300] as const;
const SCHEDULES = ['distinct', 'interleaved'] as const;
type Schedule = typeof SCHEDULES[number];
type Edge = readonly [from: string, to: string, label: string];

type Mode = {
  readonly name: string;
  readonly aperture: TraversalAperture;
  /** The edges of the graph that every paired graph holds. */
  readonly base: readonly Edge[];
  /** The readings of a complete traversal, in order, as `from>to:label@depth`. */
  readonly readings: readonly string[];
  /** A hidden edge: outside the aperture's labels, directions or depth. */
  readonly hidden: (index: number) => Edge;
};

const out = (bounds: { maxDepth: number; direction?: TraversalDirection; labels?: readonly string[] }): TraversalAperture =>
  TraversalAperture.of({ origin: 'a', ...bounds });

const MODES: readonly Mode[] = [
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

type Fixture = { readonly store: InMemoryConeRecordStore; readonly feed: MemoryConeFeed; readonly lane: ConeLaneBasis };

/** The mode's graph with `hidden` hidden edges, written after the base edges by other writers, or between them by the same writer. */
function fixture(mode: Mode, hidden: number, schedule: Schedule): Fixture {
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

type Run = { readonly records: readonly number[]; readonly bytes?: number; readonly size: number; readonly guard?: number; readonly grant?: readonly string[] };

function continuationOf(receipt: OpticReceipt): PageContinuation | null {
  return receipt instanceof CompletedObservationReceipt && receipt.coverage instanceof ContinuedCoverage ? receipt.coverage.continuation : null;
}

/** The public trace of one traversal session: every page, to the page that does not continue. */
async function trace({ store, feed, lane }: Fixture, mode: Mode, run: Run): Promise<object[]> {
  const access = new Access(run.records, run.bytes, run.grant);
  const executor = new ConeReadExecutor({
    graph: GRAPH, access, cone: async () => await Promise.resolve(lane),
    captureTraversal: async () => await captureMemoryConeBasis(GRAPH, store, feed),
    ...(run.guard === undefined ? {} : { traversalGuard: { maxPhysicalRecords: run.guard } }),
  });
  const asked = new TraversalQuestion(mode.aperture, PageSize.of(run.size));
  const pages: object[] = [];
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
      readings, status: receipt.status, cause: 'cause' in receipt ? receipt.cause : null,
      coverage: receipt instanceof CompletedObservationReceipt ? receipt.coverage.constructor.name : null,
      records: receipt.records, bytes: receipt.bytes, aggregate: { ...receipt.aggregate }, continues: continuation !== null,
    });
  } while (continuation !== null && pages.length < 50);
  return pages;
}

const readingsOf = (pages: readonly object[]): string[] => pages.flatMap((page) => ('readings' in page && Array.isArray(page.readings) ? page.readings.map(String) : []));
const last = (pages: readonly object[]): object => pages[pages.length - 1] ?? {};

/** What a complete traversal of the mode's own graph costs the observer. */
async function completionCost(mode: Mode): Promise<{ readonly records: number; readonly bytes: number }> {
  const pages = await trace(fixture(mode, 0, 'distinct'), mode, { records: [AMPLE], size: 100 });
  expect(pages).toHaveLength(1);
  expect(pages[0]).toMatchObject({ readings: mode.readings, status: 'completed', coverage: 'CompleteCoverage', continues: false });
  const [page] = pages;
  return page !== undefined && 'records' in page && 'bytes' in page ? { records: Number(page.records), bytes: Number(page.bytes) } : { records: 0, bytes: 0 };
}

/** The records a session has charged when it has emitted the first `emitted` readings: the origin, the readings and the nodes they keep. */
async function prefixRecords(mode: Mode, emitted: number): Promise<number> {
  if (emitted === 0) {
    return 1;
  }
  const [page] = await trace(fixture(mode, 0, 'distinct'), mode, { records: [AMPLE], size: emitted });
  return page !== undefined && 'records' in page ? Number(page.records) : 0;
}

/** The cone records one unbounded page asks its store for, counted by the store. */
async function physicalReads({ store, lane }: Fixture, mode: Mode): Promise<number> {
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

describe.each(MODES)('traversal noninterference: $name (#1437)', (mode) => {
  const paired = (): Fixture[] => SCHEDULES.flatMap((schedule) => HIDDEN_COUNTS.map((hidden) => fixture(mode, hidden, schedule)));

  it('charges one record for the origin, and one record and the canonical bytes for each reading, plus one for each kept node', async () => {
    const cost = await completionCost(mode);
    const kept = new Set(mode.readings.flatMap((reading) => {
      const [, from = '', to = '', depth = ''] = /^(.+)>(.+):.+@(\d+)$/u.exec(reading) ?? [];
      return Number(depth) < mode.aperture.maxDepth ? [from, to] : [];
    }));
    kept.delete('a');
    expect(cost.records).toBe(1 + mode.readings.length + kept.size);
    expect(cost.bytes).toBeGreaterThan(mode.readings.length * 40);
  });

  it.each([1, 2])('gives the same pages at page size %i with record budgets just below, at and above completion', async (size) => {
    const cost = await completionCost(mode);
    const others = paired();
    for (const records of [1, cost.records - 1, cost.records, cost.records + 1]) {
      const baseline = await trace(fixture(mode, 0, 'distinct'), mode, { records: [records], size });
      expect(last(baseline)).toMatchObject(records < cost.records
        ? { status: 'budget-exhausted', continues: false }
        : { status: 'completed', coverage: 'CompleteCoverage', aggregate: { records: cost.records, bytes: cost.bytes } });
      if (records >= cost.records) {
        // No page is empty, and no page follows the last reading.
        expect(readingsOf(baseline)).toEqual(mode.readings);
        expect(baseline).toHaveLength(Math.ceil(mode.readings.length / size));
      }
      for (const other of others) {
        expect(await trace(other, mode, { records: [records], size })).toEqual(baseline);
      }
    }
  });

  it('charges records and bytes together at byte budgets just below, at and above completion', async () => {
    const cost = await completionCost(mode);
    const others = paired();
    for (const bytes of [1, cost.bytes - 1, cost.bytes, cost.bytes + 1]) {
      for (const size of [1, 2]) {
        const baseline = await trace(fixture(mode, 0, 'distinct'), mode, { records: [AMPLE], bytes, size });
        const end = last(baseline);
        if (bytes < cost.bytes) {
          // The reading that does not fit charged no record: the aggregate holds only emitted readings.
          const emitted = readingsOf(baseline).length;
          expect(end).toMatchObject({ status: 'budget-exhausted', continues: false });
          expect(emitted).toBeLessThan(mode.readings.length);
          expect(end).toMatchObject({ aggregate: { records: await prefixRecords(mode, emitted) } });
        } else {
          expect(end).toMatchObject({ status: 'completed', coverage: 'CompleteCoverage', aggregate: cost });
        }
        for (const other of others) {
          expect(await trace(other, mode, { records: [AMPLE], bytes, size })).toEqual(baseline);
        }
      }
    }
  });

  it.each([1, 2, 3])('gives the same pages when the grant of a resumed page narrows to %i records and the next one widens', async (narrow) => {
    const cost = await completionCost(mode);
    const run: Run = { records: [cost.records, narrow, cost.records], size: 1 };
    const baseline = await trace(fixture(mode, 0, 'distinct'), mode, run);

    // The first page continues, so the narrower grant governs a resumed page.
    expect(baseline.length).toBeGreaterThanOrEqual(2);
    expect(baseline[0]).toMatchObject({ readings: mode.readings.slice(0, 1), status: 'completed', continues: true });
    for (const other of paired()) {
      expect(await trace(other, mode, run)).toEqual(baseline);
    }
  });

  it('opens the same number of cone records for every hidden count, and fails the same way at guard ceilings just below, at and above it', async () => {
    const reads = await physicalReads(fixture(mode, 0, 'distinct'), mode);
    const others = paired();
    for (const other of others) {
      // The guard counts what the store counts, and hidden adjacency adds no read.
      expect(await physicalReads(other, mode)).toBe(reads);
    }
    for (const guard of [0, reads - 1, reads, reads + 1]) {
      const baseline = await trace(fixture(mode, 0, 'distinct'), mode, { records: [AMPLE], size: 100, guard });
      expect(baseline).toHaveLength(1);
      expect(baseline[0]).toMatchObject(guard < reads
        ? { status: 'failed', cause: 'traversal-physical-guard-exceeded', continues: false }
        : { status: 'completed', coverage: 'CompleteCoverage', readings: mode.readings });
      for (const other of others) {
        expect(await trace(other, mode, { records: [AMPLE], size: 100, guard })).toEqual(baseline);
      }
    }
  });
});

describe('traversal over removed edges and nodes (#1437)', () => {
  it('reads no removed edge and no edge to a removed node, and charges nothing for them', async () => {
    const mode: Mode = {
      name: 'removals', aperture: out({ maxDepth: 2, direction: TraversalDirection.OUT }),
      base: [['a', 'b', 'links'], ['a', 'c', 'links'], ['a', 'd', 'links'], ['d', 'e', 'links']],
      readings: ['a>d:links@1', 'd>e:links@2'], hidden: () => ['a', 'a', 'links'],
    };
    const { store, feed, lane } = fixture(mode, 0, 'distinct');
    // The base patch gives nodes a..e the dots 1..5 and the edges the dots 6..9.
    feed.append('bob', [
      new EdgeRemove({ from: 'a', to: 'b', label: 'links', observedDots: [Dot.encode(new Dot('alice', 6))] }),
      new NodeRemove('c', [Dot.encode(new Dot('alice', 3))]),
    ]);

    const pages = await trace({ store, feed, lane }, mode, { records: [AMPLE], size: 100 });

    expect(pages).toHaveLength(1);
    // The origin, two readings and the kept node `d`.
    expect(pages[0]).toMatchObject({ readings: mode.readings, status: 'completed', records: 4 });
  });

  it('reads no edge of a removed origin, and charges the origin only', async () => {
    const mode: Mode = {
      name: 'removed origin', aperture: out({ maxDepth: 2, direction: TraversalDirection.BOTH }),
      base: [['a', 'b', 'links'], ['c', 'a', 'links']], readings: [], hidden: () => ['a', 'a', 'links'],
    };
    const { store, feed, lane } = fixture(mode, 0, 'distinct');
    // The base patch gives nodes a, b, c the dots 1, 2, 3.
    feed.append('bob', [new NodeRemove('a', [Dot.encode(new Dot('alice', 1))])]);

    const pages = await trace({ store, feed, lane }, mode, { records: [AMPLE], size: 100 });

    expect(pages).toEqual([expect.objectContaining({ readings: [], status: 'completed', coverage: 'CompleteCoverage', records: 1, bytes: 0, continues: false })]);
  });
});

/**
 * #1437, PR 3: a grant restricted by edge label. The hidden edges of these modes have labels
 * that the grant does not authorize. Oracle: the trace of the same request under a grant of
 * every label on the graph with no hidden edge.
 */
const GRANTED: readonly { readonly mode: Mode; readonly grant: readonly string[] }[] = MODES
  .filter((mode) => mode.aperture.labels.labels !== null)
  .flatMap((mode) => [
    { mode, grant: [...(mode.aperture.labels.labels ?? [])] },
    // A grant of more labels than the request, and still not of the hidden ones.
    { mode, grant: [...(mode.aperture.labels.labels ?? []), 'unused'] },
  ]);

describe.each(GRANTED)('traversal under a grant restricted to $grant: $mode.name (#1437)', ({ mode, grant }) => {
  const paired = (): Fixture[] => SCHEDULES.flatMap((schedule) => HIDDEN_COUNTS.map((hidden) => fixture(mode, hidden, schedule)));

  it.each([1, 2])('gives the pages of an every-label grant at page size %i, for every hidden count and record budget', async (size) => {
    const cost = await completionCost(mode);
    const fixtures = [fixture(mode, 0, 'distinct'), ...paired()];
    for (const records of [1, cost.records - 1, cost.records, cost.records + 1]) {
      const oracle = await trace(fixture(mode, 0, 'distinct'), mode, { records: [records], size });
      expect(last(oracle)).toMatchObject({ status: records < cost.records ? 'budget-exhausted' : 'completed' });
      for (const other of fixtures) {
        expect(await trace(other, mode, { records: [records], size, grant })).toEqual(oracle);
      }
    }
  });

  it('gives the same pages at byte budgets around completion, and when a resumed grant narrows and widens', async () => {
    const cost = await completionCost(mode);
    const fixtures = [fixture(mode, 0, 'distinct'), ...paired()];
    const runs: Run[] = [
      ...[cost.bytes - 1, cost.bytes].map((bytes) => ({ records: [AMPLE], bytes, size: 2 })),
      { records: [cost.records, 2, cost.records], size: 1 },
    ];
    for (const run of runs) {
      const oracle = await trace(fixture(mode, 0, 'distinct'), mode, run);
      for (const other of fixtures) {
        expect(await trace(other, mode, { ...run, grant })).toEqual(oracle);
      }
    }
  });

  it('fails the same way at guard ceilings just below, at and above the reads of a page', async () => {
    const reads = await physicalReads(fixture(mode, 0, 'distinct'), mode);
    for (const guard of [reads - 1, reads, reads + 1]) {
      const oracle = await trace(fixture(mode, 0, 'distinct'), mode, { records: [AMPLE], size: 100, guard });
      expect(oracle[0]).toMatchObject({ status: guard < reads ? 'failed' : 'completed' });
      for (const other of paired()) {
        expect(await trace(other, mode, { records: [AMPLE], size: 100, guard, grant })).toEqual(oracle);
      }
    }
  });
});

describe('a request that a label-restricted grant does not cover (#1437)', () => {
  const [labelled] = MODES;
  const everyLabel = MODES.find((mode) => mode.aperture.labels.labels === null);

  it.each([0, 300])('is refused before any cone record is read, with %i hidden edges', async (hidden) => {
    if (labelled === undefined || everyLabel === undefined) {
      throw new TypeError('expected a label-filtered mode and an every-label mode');
    }
    const refused = { readings: [], status: 'refused', cause: 'access-denied: the grant authorizes less than the requested traversal aperture', records: 0, bytes: 0, continues: false };
    const uncovered: readonly { readonly mode: Mode; readonly grant: readonly string[] }[] = [{ mode: everyLabel, grant: ['links'] }, { mode: labelled, grant: ['cites'] }];
    for (const { mode, grant } of uncovered) {
      const built = fixture(mode, hidden, 'distinct');
      const before = built.store.recordReads;

      expect(await trace(built, mode, { records: [AMPLE], size: 2, grant })).toEqual([expect.objectContaining(refused)]);
      expect(built.store.recordReads).toBe(before);
    }
  });
});
