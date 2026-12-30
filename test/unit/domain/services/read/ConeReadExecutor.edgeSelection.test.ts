import { describe, expect, it } from 'vitest';
import CompletedObservationReceipt from '../../../../../src/domain/api/CompletedObservationReceipt.ts';
import CompleteCoverage from '../../../../../src/domain/api/CompleteCoverage.ts';
import ContinuedCoverage from '../../../../../src/domain/api/ContinuedCoverage.ts';
import EdgeQuestion from '../../../../../src/domain/api/EdgeQuestion.ts';
import EdgeSelection, { type EdgeSelectionCriteria } from '../../../../../src/domain/api/EdgeSelection.ts';
import EdgeSelectionQuestion from '../../../../../src/domain/api/EdgeSelectionQuestion.ts';
import LifecyclePlurality from '../../../../../src/domain/api/LifecyclePlurality.ts';
import NodeSelection from '../../../../../src/domain/api/NodeSelection.ts';
import NodeSelectionQuestion from '../../../../../src/domain/api/NodeSelectionQuestion.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticEdgeReading from '../../../../../src/domain/api/OpticEdgeReading.ts';
import type OpticQuestion from '../../../../../src/domain/api/OpticQuestion.ts';
import type OpticReceipt from '../../../../../src/domain/api/OpticReceipt.ts';
import type PageContinuation from '../../../../../src/domain/api/PageContinuation.ts';
import PageSize from '../../../../../src/domain/api/PageSize.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import type WarpReadRequest from '../../../../../src/domain/api/WarpReadRequest.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgePropSet from '../../../../../src/domain/types/ops/EdgePropSet.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { edgeReadingOf } from '../../../../helpers/opticAnswers.ts';

/** #816 S4: the read executor answers `edgesWith` in pages, under one basis and one grant for each page. */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);

class Access extends WarpAccessPort {
  readonly asked: WarpReadRequest[] = [];
  readonly #records: number;

  constructor(records = 1_000) {
    super();
    this.#records = records;
  }

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpAccessDenied> {
    this.asked.push(request);
    return Promise.resolve(new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: this.#records, bytes: 100_000, work: 1 }) }));
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read only'));
  }
}

type Page = { readonly ids: string[]; readonly readings: OpticEdgeReading[]; readonly receipt: OpticReceipt };

function setup(feed: MemoryConeFeed, access = new Access()): ConeReadExecutor {
  const lane = ConeLaneBasis.ofLane({ lane: 'graph', store: new InMemoryConeRecordStore(), feed });
  return new ConeReadExecutor({ graph: 'graph', access, cone: async () => await Promise.resolve(lane) });
}

const asking = (criteria: EdgeSelectionCriteria, size = 10): EdgeSelectionQuestion => new EdgeSelectionQuestion(EdgeSelection.of(criteria), PageSize.of(size));

async function page(executor: ConeReadExecutor, question: OpticQuestion, continuation: PageContinuation | null = null): Promise<Page> {
  const observation = await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question, continuation });
  const readings: OpticEdgeReading[] = [];
  for await (const reading of observation) {
    readings.push(edgeReadingOf(reading));
  }
  return { ids: readings.map(({ to }) => to), readings, receipt: await observation.receipt };
}

function continuationOf(receipt: OpticReceipt): PageContinuation | null {
  return receipt instanceof CompletedObservationReceipt && receipt.coverage instanceof ContinuedCoverage ? receipt.coverage.continuation : null;
}

const linked = (to: string, counter: number, options: { readonly label?: string; readonly keys?: readonly string[] } = {}): PatchOp[] => {
  const { label = 'links', keys = ['since'] } = options;
  return [
    new NodeAdd(to, new Dot('alice', counter)), new EdgeAdd({ from: 'hub', to, label, dot: new Dot('alice', counter + 1) }),
    ...keys.map((key) => new EdgePropSet({ from: 'hub', to, label, key, value: to })),
  ];
};

/** `hub` links to a, b and c since a time, and to d without one. */
function links(...extra: readonly PatchOp[]): MemoryConeFeed {
  const feed = new MemoryConeFeed('graph');
  feed.append('alice', [new NodeAdd('hub', new Dot('alice', 1)), ...linked('a', 2), ...linked('b', 4), ...linked('d', 6, { keys: [] }), ...linked('c', 8), ...extra]);
  return feed;
}

const SINCE = { label: 'links', properties: ['since'] };

describe('ConeReadExecutor answers edgesWith in pages (#816 S4)', () => {
  it('gives each selected edge the reading of its edge question, and shows the access port the whole selection', async () => {
    const access = new Access();
    const feed = links();
    // bob added the link to b again without seeing the remove.
    feed.append('bob', [new EdgeAdd({ from: 'hub', to: 'b', label: 'links', dot: new Dot('bob', 1) })]);
    feed.append('alice', [new EdgeRemove({ from: 'hub', to: 'b', label: 'links', observedDots: ['alice:5'] })]);
    const executor = setup(feed, access);
    const { ids, readings, receipt } = await page(executor, asking({ label: 'links' }));

    expect(ids).toEqual(['a', 'b', 'd', 'c']);
    expect(receipt).toMatchObject({ status: 'completed', question: 'edge.selection/v1', coverage: CompleteCoverage.INSTANCE, records: 4, aggregate: { pages: 1, records: 4 } });
    expect(access.asked).toEqual([expect.objectContaining({
      question: 'edge.selection/v1', subject: null, key: null, edge: null, aperture: null, selection: EdgeSelection.of({ label: 'links' }),
    })]);
    for (const reading of readings) {
      expect((await page(executor, new EdgeQuestion('hub', reading.to, 'links'))).readings).toEqual([reading]);
    }
    expect(readings[1]?.plurality[0]).toBeInstanceOf(LifecyclePlurality);
  });

  it('keeps every page at the first basis, and accounts across pages', async () => {
    const feed = links();
    const executor = setup(feed);
    const question = asking(SINCE, 2);
    const first = await page(executor, question);
    feed.append('alice', [...linked('late', 10), new EdgeRemove({ from: 'hub', to: 'c', label: 'links', observedDots: ['alice:9'] })]);
    const second = await page(executor, question, continuationOf(first.receipt));
    expect([first.ids, second.ids]).toEqual([['a', 'b'], ['c']]);
    expect(second.receipt).toMatchObject({ coverage: CompleteCoverage.INSTANCE, records: 1, aggregate: { pages: 2, records: 3 } });
    expect((await page(executor, asking(SINCE))).ids).toEqual(['a', 'b', 'late']);
  });

  it.each([
    { name: 'another label', other: asking({ label: 'cites', properties: ['since'] }, 1) },
    { name: 'no label', other: asking({ properties: ['since'] }, 1) },
    { name: 'nodes', other: new NodeSelectionQuestion(NodeSelection.of({ properties: ['since'] }), PageSize.of(1)) },
  ])('refuses a continuation that asks for $name', async ({ other }) => {
    const executor = setup(links());
    const first = await page(executor, asking(SINCE, 1));
    expect(await page(executor, other, continuationOf(first.receipt))).toMatchObject({ ids: [], receipt: { status: 'refused', cause: 'continuation-binding-mismatch' } });
  });
});

describe('an edge selection shows nothing about labels and keys it does not name (#816 S4)', () => {
  type TracedPage = Pick<OpticReceipt, 'status' | 'cause' | 'records' | 'bytes' | 'aggregate'> & { readonly readings: OpticEdgeReading[]; readonly continues: boolean };

  /** The public trace of one session, without the identity of a continuation. */
  async function trace(feed: MemoryConeFeed, asked: { readonly records: number; readonly size: number; readonly criteria: EdgeSelectionCriteria }): Promise<TracedPage[]> {
    const executor = setup(feed, new Access(asked.records));
    const pages: TracedPage[] = [];
    let next: PageContinuation | null = null;
    do {
      const { readings, receipt }: Page = await page(executor, asking(asked.criteria, asked.size), next);
      const { status, cause, records, bytes, aggregate } = receipt;
      next = continuationOf(receipt);
      pages.push({ readings, status, cause, records, bytes, aggregate, continues: next !== null });
    } while (next !== null);
    return pages;
  }

  it.each([{ criteria: SINCE }, { criteria: { properties: ['since'] } }])('gives the same trace whatever other edges the graph holds, at budgets around completion: %o', async ({ criteria }) => {
    // Hidden edges in the block of the selected ones, in 40 other chunks, and hidden keys on a selected edge.
    const near = links(...Array.from({ length: 200 }, (_unused, position) => linked(`h${String(position)}`, 10 + position * 2, { label: 'secret', keys: ['hidden'] })).flat());
    const far = links(new EdgePropSet({ from: 'hub', to: 'a', label: 'links', key: 'hidden', value: 1 }));
    for (let writer = 0; writer < 40; writer += 1) {
      const name = `w${String(writer)}`;
      far.append(name, [new EdgeAdd({ from: 'hub', to: 'a', label: 'secret', dot: new Dot(name, 70_000) }), new EdgePropSet({ from: 'hub', to: 'a', label: 'secret', key: 'hidden', value: 1 })]);
    }
    for (const records of [1, 2, 3, 4]) {
      for (const size of [1, 2, 3]) {
        const baseline = await trace(links(), { records, size, criteria });
        expect(baseline.at(-1)).toMatchObject({ status: records < 3 ? 'budget-exhausted' : 'completed', continues: false });
        expect(await trace(near, { records, size, criteria })).toEqual(baseline);
        expect(await trace(far, { records, size, criteria })).toEqual(baseline);
      }
    }
  });
});
