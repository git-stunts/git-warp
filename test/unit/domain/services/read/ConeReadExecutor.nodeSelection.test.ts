import { describe, expect, it } from 'vitest';
import CompletedObservationReceipt from '../../../../../src/domain/api/CompletedObservationReceipt.ts';
import CompleteCoverage from '../../../../../src/domain/api/CompleteCoverage.ts';
import ContinuedCoverage from '../../../../../src/domain/api/ContinuedCoverage.ts';
import LifecyclePlurality from '../../../../../src/domain/api/LifecyclePlurality.ts';
import NodeQuestion from '../../../../../src/domain/api/NodeQuestion.ts';
import NodeSelection, { type NodeSelectionCriteria } from '../../../../../src/domain/api/NodeSelection.ts';
import NodeSelectionQuestion from '../../../../../src/domain/api/NodeSelectionQuestion.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticQuestion from '../../../../../src/domain/api/OpticQuestion.ts';
import type OpticReading from '../../../../../src/domain/api/OpticReading.ts';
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
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { nodeReadingOf } from '../../../../helpers/opticAnswers.ts';

/** #816 S4: the read executor answers `nodesWith` in pages, under one basis and one grant for each page. */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);

class Access extends WarpAccessPort {
  readonly asked: WarpReadRequest[] = [];
  readonly #records: number;
  readonly #bytes: number;

  constructor(records = 1_000, bytes = 100_000) {
    super();
    this.#records = records;
    this.#bytes = bytes;
  }

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpAccessDenied> {
    this.asked.push(request);
    return Promise.resolve(new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: this.#records, bytes: this.#bytes, work: 1 }) }));
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read only'));
  }
}

type Page = { readonly ids: string[]; readonly readings: OpticReading[]; readonly receipt: OpticReceipt };

function setup(feed: MemoryConeFeed, options: { readonly access?: Access; readonly guard?: number } = {}): ConeReadExecutor {
  const { access = new Access(), guard } = options;
  const lane = ConeLaneBasis.ofLane({ lane: 'graph', store: new InMemoryConeRecordStore(), feed });
  return new ConeReadExecutor({
    graph: 'graph', access, cone: async () => await Promise.resolve(lane), ...(guard === undefined ? {} : { selectionGuard: { maxPhysicalRecords: guard } }),
  });
}

const asking = (criteria: NodeSelectionCriteria, size = 10): NodeSelectionQuestion => new NodeSelectionQuestion(NodeSelection.of(criteria), PageSize.of(size));

async function page(executor: ConeReadExecutor, question: OpticQuestion, continuation: PageContinuation | null = null): Promise<Page> {
  const observation = await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question, continuation });
  const readings: OpticReading[] = [];
  for await (const reading of observation) {
    readings.push(nodeReadingOf(reading));
  }
  return { ids: readings.map(({ subject }) => subject), readings, receipt: await observation.receipt };
}

function continuationOf(receipt: OpticReceipt): PageContinuation {
  if (!(receipt instanceof CompletedObservationReceipt) || !(receipt.coverage instanceof ContinuedCoverage)) {
    throw new TypeError('expected a continued page');
  }
  return receipt.coverage.continuation;
}

const titled = (subject: string, counter: number, keys: readonly string[] = ['title']): PatchOp[] =>
  [new NodeAdd(subject, new Dot('alice', counter)), ...keys.map((key) => new NodePropSet(subject, key, subject))];

/** Nodes a, b and c with a title, and d without one. */
function tasks(...extra: readonly PatchOp[]): MemoryConeFeed {
  const feed = new MemoryConeFeed('graph');
  feed.append('alice', [...titled('a', 1), ...titled('b', 2), ...titled('d', 3, []), ...titled('c', 4), ...extra]);
  return feed;
}

describe('ConeReadExecutor answers nodesWith in pages (#816 S4)', () => {
  it('gives each selected node the reading of its node question, and shows the access port the whole selection', async () => {
    const access = new Access();
    const feed = tasks();
    feed.append('alice', [new NodeRemove('b', ['alice:2'])]);
    feed.append('bob', [new NodeAdd('b', new Dot('bob', 1))]);
    // The third title is later than the remove, and carol did not see the remove.
    ['one', 'two', 'three'].forEach((title) => feed.append('carol', [new NodePropSet('b', 'title', title)]));
    const executor = setup(feed, { access });
    const { ids, readings, receipt } = await page(executor, asking({ properties: ['title'] }));

    expect(ids).toEqual(['a', 'c', 'b']);
    expect(receipt).toMatchObject({ status: 'completed', question: 'node.selection/v1', coverage: CompleteCoverage.INSTANCE, records: 3, aggregate: { pages: 1, records: 3 } });
    expect(access.asked).toEqual([expect.objectContaining({
      question: 'node.selection/v1', subject: null, key: null, edge: null, aperture: null, selection: NodeSelection.of({ properties: ['title'] }),
    })]);
    for (const reading of readings) {
      expect((await page(executor, new NodeQuestion(reading.subject))).readings).toEqual([reading]);
    }
    expect(readings[2]?.plurality[0]).toBeInstanceOf(LifecyclePlurality);
  });

  it('keeps every page at the first basis, and accounts across pages', async () => {
    const feed = tasks();
    const executor = setup(feed);
    const question = asking({ properties: ['title'] }, 2);
    const first = await page(executor, question);
    feed.append('alice', [...titled('late', 5), new NodeRemove('c', ['alice:4'])]);
    const second = await page(executor, question, continuationOf(first.receipt));

    expect([first.ids, second.ids]).toEqual([['a', 'b'], ['c']]);
    expect(second.receipt).toMatchObject({ coverage: CompleteCoverage.INSTANCE, records: 1, aggregate: { pages: 2, records: 3 } });
    expect((await page(executor, question)).ids).toEqual(['a', 'b']);
    expect((await page(executor, asking({ properties: ['title'] }))).ids).toEqual(['a', 'b', 'late']);
  });

  it('refuses a continuation under another selection', async () => {
    const executor = setup(tasks());
    const first = await page(executor, asking({ properties: ['title'] }, 1));
    const other = await page(executor, asking({ properties: ['title'], content: true }, 1), continuationOf(first.receipt));
    expect(other).toMatchObject({ ids: [], receipt: { status: 'refused', cause: 'continuation-binding-mismatch' } });
  });

  it('ends budget-exhausted, and never complete, when the records or bytes do not fit the next node', async () => {
    for (const access of [new Access(2), new Access(1_000, 70)]) {
      const { ids, receipt } = await page(setup(tasks(), { access }), asking({ properties: ['title'] }));
      expect(ids).toEqual(['a', 'b']);
      expect(receipt).toMatchObject({ status: 'budget-exhausted', records: 2 });
    }
  });

  it('settles as cancelled with what it charged, and as failed at the internal limit', async () => {
    const observation = await setup(tasks()).read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: asking({ properties: ['title'] }) });
    expect((await observation[Symbol.asyncIterator]().next()).done).toBe(false);
    expect(await observation.cancel()).toMatchObject({ status: 'cancelled', records: 1 });
    expect(await page(setup(tasks(), { guard: 3 }), asking({ properties: ['title'] }))).toMatchObject({
      ids: [], receipt: { status: 'failed', cause: 'selection-physical-guard-exceeded', records: 0 },
    });
  });
});

describe('a node selection shows nothing about keys it does not name (#816 S4)', () => {
  /** The public trace of one session: the pages with their receipts, without the identity of a continuation. */
  async function trace(feed: MemoryConeFeed, records: number, size: number): Promise<object[]> {
    const executor = setup(feed, { access: new Access(records) });
    const question = asking({ properties: ['title'] }, size);
    const pages: object[] = [];
    let next: PageContinuation | null = null;
    do {
      const { readings, receipt }: Page = await page(executor, question, next);
      const { status, cause, records: charged, bytes, aggregate } = receipt;
      next = receipt instanceof CompletedObservationReceipt && receipt.coverage instanceof ContinuedCoverage ? receipt.coverage.continuation : null;
      pages.push({ readings, status, cause, charged, bytes, aggregate, continues: next !== null });
    } while (next !== null);
    return pages;
  }

  it('gives the same trace whatever other nodes and keys the graph holds, at budgets around completion', async () => {
    // Hidden nodes in the block of the selected ones, in 40 other chunks, and hidden keys on a selected node.
    const near = tasks(...Array.from({ length: 300 }, (_unused, position) => titled(`h${String(position)}`, 10 + position, ['secret'])).flat());
    const far = tasks(new NodePropSet('a', 'secret', 1), new NodePropSet('d', 'secret', 1));
    for (let writer = 0; writer < 40; writer += 1) {
      const name = `w${String(writer)}`;
      far.append(name, [new NodeAdd(name, new Dot(name, 70_000)), new NodePropSet(name, 'secret', 1)]);
    }
    for (const records of [1, 2, 3, 4]) {
      for (const size of [1, 2, 3]) {
        const baseline = await trace(tasks(), records, size);
        expect(baseline.at(-1)).toMatchObject({ status: records < 3 ? 'budget-exhausted' : 'completed', continues: false });
        expect(await trace(near, records, size)).toEqual(baseline);
        expect(await trace(far, records, size)).toEqual(baseline);
      }
    }
  });
});
