import { describe, expect, it } from 'vitest';
import BudgetExhaustedObservationReceipt from '../../../../../src/domain/api/BudgetExhaustedObservationReceipt.ts';
import CompleteCoverage from '../../../../../src/domain/api/CompleteCoverage.ts';
import CompletedObservationReceipt from '../../../../../src/domain/api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../../../../src/domain/api/ContinuedCoverage.ts';
import GrantLimitedContinuedCoverage from '../../../../../src/domain/api/GrantLimitedContinuedCoverage.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticEdgeReading from '../../../../../src/domain/api/OpticEdgeReading.ts';
import type OpticReceipt from '../../../../../src/domain/api/OpticReceipt.ts';
import type PageContinuation from '../../../../../src/domain/api/PageContinuation.ts';
import PageSize from '../../../../../src/domain/api/PageSize.ts';
import PageSizeContinuedCoverage from '../../../../../src/domain/api/PageSizeContinuedCoverage.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import TraversalAperture from '../../../../../src/domain/api/TraversalAperture.ts';
import TraversalDirection from '../../../../../src/domain/api/TraversalDirection.ts';
import TraversalQuestion from '../../../../../src/domain/api/TraversalQuestion.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import WarpTraversalReadGrant from '../../../../../src/domain/api/WarpTraversalReadGrant.ts';
import type WarpReadRequest from '../../../../../src/domain/api/WarpReadRequest.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import StrandTraversalCapture from '../../../../../src/domain/services/cone/StrandTraversalCapture.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { edgeReadingOf } from '../../../../helpers/opticAnswers.ts';
import { captureMemoryConeBasis } from '../../../../helpers/captureMemoryConeBasis.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/**
 * #1052, traversal rulings 1 to 3 (https://github.com/git-stunts/git-warp/issues/1052#issuecomment-7423771833):
 * a deterministic breadth-first walk that expands each node once and emits each qualifying edge
 * once, with its depth, in pages under the #1280 paging model.
 */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);

/** Grants each read in turn the next record limit of `limits`; the last limit repeats. */
class Access extends WarpAccessPort {
  readonly asked: WarpReadRequest[] = [];
  readonly #limits: readonly number[];

  constructor(limits: readonly number[] = [1000]) {
    super();
    this.#limits = limits;
  }

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpTraversalReadGrant | WarpAccessDenied> {
    const records = this.#limits[Math.min(this.asked.length, this.#limits.length - 1)] ?? 1;
    this.asked.push(request);
    const fields = { authority: 'reader', budget: ReadBudget.of({ records, bytes: 4096, work: 1 }) };
    return Promise.resolve(request.aperture === null
      ? new WarpReadGrant(fields)
      : new WarpTraversalReadGrant({ ...fields, aperture: TraversalAperture.of({
          origin: request.aperture.origin, maxDepth: 10, direction: TraversalDirection.BOTH,
        }) }));
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read only'));
  }
}

type Page = { readonly readings: OpticEdgeReading[]; readonly receipt: OpticReceipt };

/** A graph whose edges are `from>to` or `from>to:label` (label `links` when omitted), added in order by one writer. */
function graph(edges: readonly string[], extra: readonly PatchOp[] = []): MemoryConeFeed {
  const feed = new MemoryConeFeed('graph');
  let counter = 0;
  const nodes = new Set<string>();
  const ops: PatchOp[] = [];
  for (const edge of edges) {
    const [ends = '', label = 'links'] = edge.split(':');
    const [from = '', to = ''] = ends.split('>');
    for (const node of [from, to].filter((name) => !nodes.has(name))) {
      nodes.add(node);
      ops.push(new NodeAdd(node, new Dot('alice', ++counter)));
    }
    ops.push(new EdgeAdd({ from, to, label, dot: new Dot('alice', ++counter) }));
  }
  feed.append('alice', [...ops, ...extra]);
  return feed;
}

function setup(feed: MemoryConeFeed, access: Access = new Access()): ConeReadExecutor {
  const store = new InMemoryConeRecordStore();
  const basis = ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
  return new ConeReadExecutor({ graph: 'graph', access, captureTraversal: async () => await captureMemoryConeBasis('graph', store, feed), cone: async () => await Promise.resolve(basis) });
}

function traversal(bounds: { readonly maxDepth: number; readonly direction?: TraversalDirection; readonly labels?: readonly string[] }, size = 100, origin = 'a'): TraversalQuestion {
  return new TraversalQuestion(TraversalAperture.of({ origin, ...bounds }), PageSize.of(size));
}

async function page(executor: ConeReadExecutor, question: TraversalQuestion, continuation: PageContinuation | null = null): Promise<Page> {
  const observation = await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question, continuation });
  const readings: OpticEdgeReading[] = [];
  for await (const reading of observation) {
    readings.push(edgeReadingOf(reading));
  }
  return { readings, receipt: await observation.receipt };
}

function continuationOf(receipt: OpticReceipt): PageContinuation {
  if (!(receipt instanceof CompletedObservationReceipt) || !(receipt.coverage instanceof ContinuedCoverage)) {
    throw new TypeError('expected a continued page');
  }
  return receipt.coverage.continuation;
}

function coverageOf(receipt: OpticReceipt): unknown {
  return receipt instanceof CompletedObservationReceipt ? receipt.coverage : receipt;
}

/** Each reading as `from>to@depth`. */
function steps(readings: readonly OpticEdgeReading[]): string[] {
  return readings.map((reading) => `${reading.from}>${reading.to}@${String(reading.depth)}`);
}

/** `a` reaches `d` by two paths, and `d` reaches `e`. */
const DIAMOND = ['a>b', 'a>c', 'b>d', 'c>d', 'd>e'];

describe('ConeReadExecutor traverses breadth-first from an origin', () => {
  it('opens the strand capture after the access port grants its revision', async () => {
    const feed = graph(['a>b']);
    const store = new InMemoryConeRecordStore();
    const basis = ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
    const metadata = await captureMemoryConeBasis('graph', store, feed);
    const strandId = 'b'.repeat(64);
    const access = new Access();
    let resolutions = 0;
    const captured = new StrandTraversalCapture(metadata, async () => {
      expect(access.asked).toHaveLength(1);
      expect(access.asked[0]).toMatchObject({ strandId, revision: metadata.identity });
      resolutions++;
      return metadata;
    });
    const executor = new ConeReadExecutor({
      graph: 'graph', strandId, access, captureTraversal: async () => captured, cone: async () => basis,
    });

    const { readings, receipt } = await page(executor, traversal({ maxDepth: 1 }));
    expect(resolutions).toBe(1);
    expect(steps(readings)).toEqual(['a>b@1']);
    expect(coverageOf(receipt)).toBe(CompleteCoverage.INSTANCE);
  });

  it('expands each node once, level by level, and keeps the edge to a node already reached', async () => {
    const { readings, receipt } = await page(setup(graph(DIAMOND)), traversal({ maxDepth: 3 }));

    expect(steps(readings)).toEqual(['a>b@1', 'a>c@1', 'b>d@2', 'c>d@2', 'd>e@3']);
    expect(readings.every((reading) => reading.present && reading.label === 'links')).toBe(true);
    expect(coverageOf(receipt)).toBe(CompleteCoverage.INSTANCE);
    // Five readings of 62 canonical bytes each (#1437).
    expect(receipt).toMatchObject({ question: 'node.traverse/v1', records: 1 + 5 + 3, bytes: 5 * 62 });
  });

  it('never expands past maxDepth, and reaching it is completion', async () => {
    const { readings, receipt } = await page(setup(graph(DIAMOND)), traversal({ maxDepth: 1 }));

    expect(steps(readings)).toEqual(['a>b@1', 'a>c@1']);
    expect(coverageOf(receipt)).toBe(CompleteCoverage.INSTANCE);
  });

  it('reaches only the origin at depth 0: no edge and no record', async () => {
    const { readings, receipt } = await page(setup(graph(DIAMOND)), traversal({ maxDepth: 0 }));

    expect(readings).toEqual([]);
    expect(coverageOf(receipt)).toBe(CompleteCoverage.INSTANCE);
    expect(receipt.records).toBe(0);
  });

  it('ends on a cycle, emitting the edge that closes it once', async () => {
    const { readings, receipt } = await page(setup(graph(['a>b', 'b>c', 'c>a'])), traversal({ maxDepth: 10 }));

    expect(steps(readings)).toEqual(['a>b@1', 'b>c@2', 'c>a@3']);
    expect(coverageOf(receipt)).toBe(CompleteCoverage.INSTANCE);
  });

  it('emits a self-loop once in each direction mode', async () => {
    const feed = graph(['a>a:self', 'a>b', 'c>a']);
    const executor = setup(feed);

    const out = await page(executor, traversal({ maxDepth: 1 }));
    const into = await page(executor, traversal({ maxDepth: 1, direction: TraversalDirection.IN }));
    const both = await page(executor, traversal({ maxDepth: 1, direction: TraversalDirection.BOTH }));

    expect(steps(out.readings)).toEqual(['a>a@1', 'a>b@1']);
    expect(steps(into.readings)).toEqual(['a>a@1', 'c>a@1']);
    expect(steps(both.readings)).toEqual(['a>a@1', 'a>b@1', 'c>a@1']);
  });

  it('walks incoming edges against their direction', async () => {
    const { readings } = await page(setup(graph(DIAMOND)), traversal({ maxDepth: 3, direction: TraversalDirection.IN }, 100, 'e'));

    expect(steps(readings)).toEqual(['d>e@1', 'b>d@2', 'c>d@2', 'a>b@3', 'a>c@3']);
  });

  it('emits an edge once when both of its ends are expanded in both directions', async () => {
    const { readings } = await page(setup(graph(['a>b', 'c>a', 'b>c'])), traversal({ maxDepth: 3, direction: TraversalDirection.BOTH }));

    expect(steps(readings)).toEqual(['a>b@1', 'c>a@1', 'b>c@2']);
  });

  it('follows only the labels its filter admits, without reading the other edges', async () => {
    const executor = setup(graph(['a>b:x', 'a>c:y', 'b>d:x', 'c>e:x']));

    const filtered = await page(executor, traversal({ maxDepth: 3, labels: ['x'] }));
    const all = await page(executor, traversal({ maxDepth: 3 }));

    expect(steps(filtered.readings)).toEqual(['a>b@1', 'b>d@2']);
    expect(steps(all.readings)).toEqual(['a>b@1', 'a>c@1', 'b>d@2', 'c>e@2']);
    expect(filtered.receipt.records).toBeLessThan(all.receipt.records);
  });

  it('answers an empty, complete page from an origin that is not alive or was never written', async () => {
    const executor = setup(graph(['a>b'], [new NodeRemove('a', ['alice:1'])]));

    for (const origin of ['a', 'never-written']) {
      const { readings, receipt } = await page(executor, traversal({ maxDepth: 2 }, 100, origin));
      expect(readings).toEqual([]);
      expect(coverageOf(receipt)).toBe(CompleteCoverage.INSTANCE);
    }
  });

  it('charges the origin, each reading and each identity it keeps for later expansion, and no storage record (#1437)', async () => {
    const executor = setup(graph(['a>b']));

    const shallow = await page(executor, traversal({ maxDepth: 1 }));
    const deep = await page(executor, traversal({ maxDepth: 2 }));

    // The origin and the reading `a>b`.
    expect(shallow.receipt.records).toBe(1 + 1);
    // As above, plus `b`, kept for expansion at depth 1.
    expect(deep.receipt.records).toBe(1 + 1 + 1);
    // The canonical bytes of the one reading; its depth has one digit at both depths.
    expect(shallow.receipt.bytes).toBeGreaterThan(0);
    expect(deep.receipt.bytes).toBe(shallow.receipt.bytes);
  });
});

describe('ConeReadExecutor pages a traversal', () => {
  it('continues at its page size and reads every edge once across pages, with the aggregate', async () => {
    const executor = setup(graph(DIAMOND));
    const question = traversal({ maxDepth: 3 }, 2);

    const first = await page(executor, question);
    const second = await page(executor, question, continuationOf(first.receipt));
    const third = await page(executor, question, continuationOf(second.receipt));

    expect([steps(first.readings), steps(second.readings), steps(third.readings)]).toEqual([['a>b@1', 'a>c@1'], ['b>d@2', 'c>d@2'], ['d>e@3']]);
    expect(coverageOf(first.receipt)).toBeInstanceOf(PageSizeContinuedCoverage);
    expect(coverageOf(third.receipt)).toBe(CompleteCoverage.INSTANCE);
    const records = [first, second, third].map((each) => each.receipt.records);
    const bytes = [first, second, third].map((each) => each.receipt.bytes);
    expect(records).toEqual([1 + 2 + 2, 2 + 1, 1]);
    expect(third.receipt.aggregate).toMatchObject({ pages: 3, records: 9, bytes: bytes[0]! + bytes[1]! + bytes[2]! });
  });

  it('ends budget-exhausted, not complete, when the session runs out of records before maxDepth', async () => {
    // The origin, `a>b` and keeping `b` use the three records; `b>c` needs a fourth.
    const { readings, receipt } = await page(setup(graph(['a>b', 'b>c']), new Access([3])), traversal({ maxDepth: 2 }));

    expect(steps(readings)).toEqual(['a>b@1']);
    expect(receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(receipt).toMatchObject({ records: 3, aggregate: { pages: 1, records: 3 } });
  });

  it('ends budget-exhausted before an edge whose reached node the session cannot afford to keep', async () => {
    // The origin uses one record. The reading `a>b` and keeping `b` for depth 2 cost two together, so the edge is not emitted and neither is charged.
    const { readings, receipt } = await page(setup(graph(['a>b']), new Access([2])), traversal({ maxDepth: 2 }));

    expect(readings).toEqual([]);
    expect(receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(receipt).toMatchObject({ records: 1, aggregate: { pages: 1, records: 1 } });
  });

  it('continues a page that a narrower new grant stops, and a wider grant reads the rest once (r4799958562)', async () => {
    // The second grant affords `b>d` and keeping `d`, and not `c>d`.
    const executor = setup(graph(DIAMOND), new Access([1000, 2, 1000]));
    const question = traversal({ maxDepth: 3 }, 2);

    const first = await page(executor, question);
    const second = await page(executor, question, continuationOf(first.receipt));
    const third = await page(executor, question, continuationOf(second.receipt));

    const coverage = coverageOf(second.receipt);
    expect(coverage).toBeInstanceOf(GrantLimitedContinuedCoverage);
    expect(coverage instanceof GrantLimitedContinuedCoverage ? coverage.recordLimit : null).toBe(2);
    expect(second.receipt.records).toBe(2);
    expect(coverageOf(third.receipt)).toBe(CompleteCoverage.INSTANCE);
    expect([first, second, third].map((each) => steps(each.readings))).toEqual([['a>b@1', 'a>c@1'], ['b>d@2'], ['c>d@2', 'd>e@3']]);
  });
});
