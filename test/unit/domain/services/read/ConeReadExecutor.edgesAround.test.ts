import { describe, expect, it } from 'vitest';
import BudgetExhaustedObservationReceipt from '../../../../../src/domain/api/BudgetExhaustedObservationReceipt.ts';
import CancelledObservationReceipt from '../../../../../src/domain/api/CancelledObservationReceipt.ts';
import FailedObservationReceipt from '../../../../../src/domain/api/FailedObservationReceipt.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import ConeStoreUnavailableError from '../../../../../src/domain/errors/ConeStoreUnavailableError.ts';
import OpticError from '../../../../../src/domain/errors/OpticError.ts';
import ConeNeighbourhoodCursor from '../../../../../src/domain/services/read/ConeNeighbourhoodCursor.ts';
import CompleteCoverage from '../../../../../src/domain/api/CompleteCoverage.ts';
import CompletedObservationReceipt from '../../../../../src/domain/api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../../../../src/domain/api/ContinuedCoverage.ts';
import EdgesAroundQuestion from '../../../../../src/domain/api/EdgesAroundQuestion.ts';
import GrantLimitedContinuedCoverage from '../../../../../src/domain/api/GrantLimitedContinuedCoverage.ts';
import LifecyclePlurality from '../../../../../src/domain/api/LifecyclePlurality.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticEdgeReading from '../../../../../src/domain/api/OpticEdgeReading.ts';
import type OpticReceipt from '../../../../../src/domain/api/OpticReceipt.ts';
import PageContinuation from '../../../../../src/domain/api/PageContinuation.ts';
import PageSize from '../../../../../src/domain/api/PageSize.ts';
import PageSizeContinuedCoverage from '../../../../../src/domain/api/PageSizeContinuedCoverage.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import RefusedObservationReceipt from '../../../../../src/domain/api/RefusedObservationReceipt.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import type WarpReadRequest from '../../../../../src/domain/api/WarpReadRequest.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import type LogFields from '../../../../../src/domain/types/log/LogFields.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import LoggerPort from '../../../../../src/ports/LoggerPort.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { edgeReadingOf } from '../../../../helpers/opticAnswers.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { chunkOf, endsLeaf } from '../../../../helpers/selectionLeafChunks.ts';

/** #1052, decision D1: `edgesAround` returns one edge reading per present edge, in pages. */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);

class Access extends WarpAccessPort {
  readonly asked: WarpReadRequest[] = [];
  records: number;
  denyAfter: number;

  constructor(records = 1000, denyAfter = Number.POSITIVE_INFINITY) {
    super();
    this.records = records;
    this.denyAfter = denyAfter;
  }

  override authorizeRead(request: WarpReadRequest): Promise<WarpReadGrant | WarpAccessDenied> {
    this.asked.push(request);
    if (this.asked.length > this.denyAfter) {
      return Promise.resolve(new WarpAccessDenied('revoked'));
    }
    return Promise.resolve(new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: this.records, bytes: 4096, work: 1 }) }));
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read only'));
  }
}

type Page = { readonly readings: OpticEdgeReading[]; readonly receipt: OpticReceipt };

function setup(feed: MemoryConeFeed, access: Access = new Access()): ConeReadExecutor {
  const basis = ConeLaneBasis.ofLane({ lane: 'graph', store: new InMemoryConeRecordStore(), feed });
  return new ConeReadExecutor({ graph: 'graph', access, cone: async () => await Promise.resolve(basis) });
}

type Reader = { readonly observer?: ObserverIdentity; readonly purpose?: Purpose };

async function page(executor: ConeReadExecutor, question: EdgesAroundQuestion, continuation: PageContinuation | null = null, { observer = OBSERVER, purpose = PURPOSE }: Reader = {}): Promise<Page> {
  const observation = await executor.read({ observer, purpose, budget: null, question, continuation });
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

/** Hub `h` with outgoing edges to t0..t(n-1) and incoming edges from s0..s(m-1). */
function hub(outgoing: number, incoming: number): MemoryConeFeed {
  const feed = new MemoryConeFeed('graph');
  let counter = 1;
  const ops: PatchOp[] = [new NodeAdd('h', new Dot('alice', counter))];
  for (let i = 0; i < outgoing; i += 1) {
    ops.push(new NodeAdd(`t${i}`, new Dot('alice', ++counter)));
    ops.push(new EdgeAdd({ from: 'h', to: `t${i}`, label: 'links', dot: new Dot('alice', ++counter) }));
  }
  for (let i = 0; i < incoming; i += 1) {
    ops.push(new NodeAdd(`s${i}`, new Dot('alice', ++counter)));
    ops.push(new EdgeAdd({ from: `s${i}`, to: 'h', label: 'links', dot: new Dot('alice', ++counter) }));
  }
  feed.append('alice', ops);
  return feed;
}

function names(readings: readonly OpticEdgeReading[]): string[] {
  return readings.map((reading) => `${reading.from}>${reading.to}`);
}

describe('ConeReadExecutor answers edgesAround in pages', () => {
  it('keeps alice\'s edge chunk in the tail of each adjacency directory, as the record counts below assume (#1292)', () => {
    expect(endsLeaf(chunkOf('alice', 1, 'edge'))).toBe(false);
  });

  it('reads every present edge, outgoing first, in one complete page when it fits', async () => {
    const { readings, receipt } = await page(setup(hub(2, 1)), new EdgesAroundQuestion('h', PageSize.of(10)));

    expect(names(readings)).toEqual(['h>t0', 'h>t1', 's0>h']);
    expect(readings.every((reading) => reading.present && reading.label === 'links')).toBe(true);
    expect(receipt).toBeInstanceOf(CompletedObservationReceipt);
    expect(receipt instanceof CompletedObservationReceipt ? receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
    // The node; per direction the directory root and tail (alice's one chunk is in the tail) and a block;
    // one address page that both directions share; and an edge record and its other endpoint per edge.
    expect(receipt).toMatchObject({ question: 'node.edges-around/v1', records: 1 + 2 * (2 + 1) + 1 + 3 * 2, bytes: 0, aggregate: { pages: 1, records: 14, bytes: 0 } });
  });

  it('reads a 3-page neighbourhood through continuations and accounts for it across pages', async () => {
    const executor = setup(hub(3, 2));
    const question = new EdgesAroundQuestion('h', PageSize.of(2));

    const first = await page(executor, question);
    const second = await page(executor, question, continuationOf(first.receipt));
    const third = await page(executor, question, continuationOf(second.receipt));

    expect([names(first.readings), names(second.readings), names(third.readings)]).toEqual([['h>t0', 'h>t1'], ['h>t2', 's0>h'], ['s1>h']]);
    expect(third.receipt instanceof CompletedObservationReceipt ? third.receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
    // Each page opens again the node, the root and tail of each directory and each block it walks, and the address page.
    expect(first.receipt).toMatchObject({ records: 1 + 2 + 1 + 1 + 2 * 2, aggregate: { pages: 1, records: 9 } });
    expect(second.receipt).toMatchObject({ records: 1 + (2 + 1 + 1 + 2) + (2 + 1 + 2), aggregate: { pages: 2, records: 21 } });
    expect(third.receipt).toMatchObject({ records: 1 + 2 + 1 + 1 + 2, aggregate: { pages: 3, records: 28, bytes: 0 } });
  });

  it('answers an empty, complete page for a node with no edges and for a node that is not alive', async () => {
    const feed = hub(1, 0);
    feed.append('alice', [new NodeAdd('lonely', new Dot('alice', 4))]);
    feed.append('alice', [new NodeRemove('h', ['alice:1'])]);
    const executor = setup(feed);

    for (const subject of ['lonely', 'h', 'never-written']) {
      const { readings, receipt } = await page(executor, new EdgesAroundQuestion(subject));
      expect(readings).toEqual([]);
      expect(receipt instanceof CompletedObservationReceipt ? receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
    }
  });

  it('skips removed edges and edges whose other endpoint is gone, and reads a self-loop once', async () => {
    const feed = hub(3, 0);
    feed.append('alice', [new EdgeRemove({ from: 'h', to: 't0', label: 'links', observedDots: ['alice:3'] })]);
    feed.append('alice', [new NodeRemove('t1', ['alice:4'])]);
    feed.append('alice', [new EdgeAdd({ from: 'h', to: 'h', label: 'self', dot: new Dot('alice', 8) })]);

    const { readings } = await page(setup(feed), new EdgesAroundQuestion('h'));

    expect(readings.map((reading) => `${reading.from}>${reading.to}:${reading.label}`)).toEqual(['h>t2:links', 'h>h:self']);
  });

  it('reports LifecyclePlurality on an edge whose remove raced an add', async () => {
    const feed = hub(1, 0);
    feed.append('alice', [new EdgeRemove({ from: 'h', to: 't0', label: 'links', observedDots: ['alice:3'] })]);
    feed.append('bob', [new EdgeAdd({ from: 'h', to: 't0', label: 'links', dot: new Dot('bob', 1) })]);

    const { readings } = await page(setup(feed), new EdgesAroundQuestion('h'));

    expect(readings).toHaveLength(1);
    expect(readings[0]?.plurality[0]).toBeInstanceOf(LifecyclePlurality);
  });

  it('keeps every page at the first page\'s basis', async () => {
    const feed = hub(2, 0);
    const executor = setup(feed);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));

    const first = await page(executor, question);
    feed.append('alice', [new NodeAdd('late', new Dot('alice', 6)), new EdgeAdd({ from: 'h', to: 'late', label: 'links', dot: new Dot('alice', 7) })]);
    const second = await page(executor, question, continuationOf(first.receipt));
    const fresh = await page(executor, new EdgesAroundQuestion('h'));

    expect(names(second.readings)).toEqual(['h>t1']);
    expect(second.receipt instanceof CompletedObservationReceipt ? second.receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
    expect(names(fresh.readings)).toEqual(['h>t0', 'h>t1', 'h>late']);
  });

  it('ends budget-exhausted, with no continuation, when the session runs out of records mid-page', async () => {
    // The first page costs 9; the second reads its node, the root and tail and the block, then has no record left for the address page.
    const executor = setup(hub(3, 0), new Access(13));
    const question = new EdgesAroundQuestion('h', PageSize.of(2));

    const first = await page(executor, question);
    const second = await page(executor, question, continuationOf(first.receipt));

    expect(names(first.readings)).toEqual(['h>t0', 'h>t1']);
    expect(second.readings).toEqual([]);
    expect(second.receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(second.receipt).toMatchObject({ records: 4, aggregate: { pages: 2, records: 13 } });
  });

  it('ends budget-exhausted before an edge whose records would pass the budget', async () => {
    // The node, the root and tail, the block and the address page cost 5; the edge record of h>t0 would be the sixth.
    const { readings, receipt } = await page(setup(hub(1, 0), new Access(5)), new EdgesAroundQuestion('h'));

    expect(readings).toEqual([]);
    expect(receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(receipt).toMatchObject({ records: 5, aggregate: { pages: 1, records: 5 } });
  });

  it('ends budget-exhausted before reading the node when no record is left', async () => {
    // The first page costs exactly the 9 records granted.
    const executor = setup(hub(3, 0), new Access(9));
    const question = new EdgesAroundQuestion('h', PageSize.of(2));

    const first = await page(executor, question);
    const second = await page(executor, question, continuationOf(first.receipt));

    expect(second.receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(second.receipt).toMatchObject({ records: 0, aggregate: { pages: 2, records: 9 } });
  });

  it('continues a page that a narrower new grant stops at the next unread edge, and a wider grant reads the rest once (r4799958562)', async () => {
    const access = new Access(1000);
    const executor = setup(hub(4, 0), access);
    const question = new EdgesAroundQuestion('h', PageSize.of(2));
    // The node, the root and tail, the block, the address page, then an edge and its endpoint per edge.
    const first = await page(executor, question);

    // The new grant allows 8 of the 991 left: h>t2 costs 7, and the endpoint record of h>t3 would be the ninth.
    access.records = 8;
    const second = await page(executor, question, continuationOf(first.receipt));
    access.records = 1000;
    const third = await page(executor, question, continuationOf(second.receipt));

    expect([first, second, third].map((each) => names(each.readings))).toEqual([['h>t0', 'h>t1'], ['h>t2'], ['h>t3']]);
    expect(second.receipt).toBeInstanceOf(CompletedObservationReceipt);
    const coverage = second.receipt instanceof CompletedObservationReceipt ? second.receipt.coverage : null;
    expect(coverage).toBeInstanceOf(ContinuedCoverage);
    expect(coverage).toBeInstanceOf(GrantLimitedContinuedCoverage);
    expect(coverage instanceof GrantLimitedContinuedCoverage ? coverage.recordLimit : null).toBe(8);
    expect(second.receipt).toMatchObject({ records: 8, aggregate: { pages: 2, records: 17 } });
    expect(third.receipt instanceof CompletedObservationReceipt ? third.receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
  });

  it('continues at the same position from a page that a grant too narrow for one edge stops, across repeated resumes (r4799958562)', async () => {
    const access = new Access(1000);
    const executor = setup(hub(3, 0), access);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    const first = await page(executor, question);

    // A grant of 4 reads the node, the root and tail and the block, and stops before the address page.
    access.records = 4;
    const stalled = await page(executor, question, continuationOf(first.receipt));
    const again = await page(executor, question, continuationOf(stalled.receipt));
    access.records = 1000;
    const second = await page(executor, question, continuationOf(again.receipt));
    const third = await page(executor, question, continuationOf(second.receipt));

    expect([first, stalled, again, second, third].map((each) => names(each.readings))).toEqual([['h>t0'], [], [], ['h>t1'], ['h>t2']]);
    for (const each of [stalled, again]) {
      const coverage = each.receipt instanceof CompletedObservationReceipt ? each.receipt.coverage : null;
      expect(coverage).toBeInstanceOf(GrantLimitedContinuedCoverage);
      expect(coverage instanceof GrantLimitedContinuedCoverage ? coverage.recordLimit : null).toBe(4);
      expect(each.receipt.records).toBe(4);
    }
    // Every stopped page still counts against the session.
    expect(third.receipt).toMatchObject({ aggregate: { pages: 5 } });
    expect(third.receipt instanceof CompletedObservationReceipt ? third.receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
  });

  it('gives a page that its page size stops page-size continued coverage', async () => {
    const { receipt } = await page(setup(hub(2, 0)), new EdgesAroundQuestion('h', PageSize.of(1)));
    const coverage = receipt instanceof CompletedObservationReceipt ? receipt.coverage : null;

    expect(coverage).toBeInstanceOf(PageSizeContinuedCoverage);
    expect(coverage).not.toBeInstanceOf(GrantLimitedContinuedCoverage);
    expect(coverage instanceof PageSizeContinuedCoverage ? coverage.pageSize.records : null).toBe(1);
  });

  it('ends budget-exhausted, with no continuation, when a new grant equal to the session remainder stops the page (r4799958562)', async () => {
    // The first page costs 9 of 12; the new grant of 3 equals what the session has left, so the session is spent.
    const access = new Access(12);
    const executor = setup(hub(3, 0), access);
    const question = new EdgesAroundQuestion('h', PageSize.of(2));
    const first = await page(executor, question);

    access.records = 3;
    const second = await page(executor, question, continuationOf(first.receipt));

    expect(second.receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(second.receipt).toMatchObject({ records: 3, aggregate: { pages: 2, records: 12 } });
  });

  it('does not let a wider new grant extend the session past its first grant (r4799958562)', async () => {
    // The first page costs 9 of the 12 records first granted; the resume is granted 1000.
    const access = new Access(12);
    const executor = setup(hub(3, 0), access);
    const question = new EdgesAroundQuestion('h', PageSize.of(2));
    const first = await page(executor, question);

    access.records = 1000;
    const second = await page(executor, question, continuationOf(first.receipt));

    expect(second.readings).toEqual([]);
    expect(second.receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(second.receipt).toMatchObject({ records: 3, aggregate: { pages: 2, records: 12 } });
  });

  it('continues from the right position across repeated resumes under narrower, wider and unchanged grants (r4799958562)', async () => {
    const access = new Access(33);
    const executor = setup(hub(4, 0), access);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));

    const first = await page(executor, question);
    access.records = 7;
    const second = await page(executor, question, continuationOf(first.receipt));
    access.records = 500;
    const third = await page(executor, question, continuationOf(second.receipt));
    access.records = 33;
    const fourth = await page(executor, question, continuationOf(third.receipt));

    // Each page reads exactly the next edge: none is lost or read twice.
    expect([first, second, third, fourth].map((each) => names(each.readings))).toEqual([['h>t0'], ['h>t1'], ['h>t2'], ['h>t3']]);
    expect([first, second, third].map((each) => each.receipt.records)).toEqual([7, 7, 7]);
    expect(fourth.receipt instanceof CompletedObservationReceipt ? fourth.receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
    // The session total keeps every earlier cost; the fourth page's 9 records (its edge, then the empty `in`
    // directory's root and tail) fit the 12 the first grant has left.
    expect(fourth.receipt).toMatchObject({ records: 9, aggregate: { pages: 4, records: 30 } });
  });

  it('refuses a consumed continuation, one this executor never issued, one another executor issued, and a resume for another subject', async () => {
    const access = new Access(1000, 3);
    const executor = setup(hub(4, 0), access);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    const first = await page(executor, question);
    const continuation = continuationOf(first.receipt);

    const second = await page(executor, question, continuation);
    const again = await page(executor, question, continuation);
    const foreign = await page(executor, question, new PageContinuation());
    const rebound = await page(executor, new EdgesAroundQuestion('t0'), continuationOf(second.receipt));
    const otherExecutor = await page(setup(hub(4, 0)), question, continuationOf((await page(executor, question)).receipt));

    expect(names(second.readings)).toEqual(['h>t1']);
    expect([again, foreign, rebound].map((refused) => refused.receipt.cause)).toEqual(['continuation-consumed', 'continuation-unrecognized', 'continuation-binding-mismatch']);
    expect(otherExecutor.receipt.cause).toBe('continuation-unrecognized');
    for (const refused of [again, foreign, rebound, otherExecutor]) {
      expect(refused.receipt).toBeInstanceOf(RefusedObservationReceipt);
      expect(refused.readings).toEqual([]);
    }
  });

  it('refuses a resume on the same executor as another observer, and as another purpose (F-3)', async () => {
    const access = new Access();
    const executor = setup(hub(4, 0), access);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));

    const asOther = await page(executor, question, continuationOf((await page(executor, question)).receipt), { observer: ObserverIdentity.of('person', 'other') });
    const forOther = await page(executor, question, continuationOf((await page(executor, question)).receipt), { purpose: Purpose.of('tasks', 'export', 1) });

    for (const refused of [asOther, forOther]) {
      expect(refused.receipt).toBeInstanceOf(RefusedObservationReceipt);
      expect(refused.receipt.cause).toBe('continuation-binding-mismatch');
      expect(refused.readings).toEqual([]);
    }
    // Each refusal is decided before access is asked, so only the two first pages reach the port.
    expect(access.asked).toHaveLength(2);
  });

  it('reports on a refused resume the aggregate of the receipt that issued its continuation (F-6, F-15)', async () => {
    const access = new Access(1000, 3);
    const executor = setup(hub(4, 0), access);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    const first = await page(executor, question);
    const continuation = continuationOf(first.receipt);

    const rebound = await page(executor, new EdgesAroundQuestion('t0'), continuationOf((await page(executor, question)).receipt));
    const second = await page(executor, question, continuation);
    const again = await page(executor, question, continuation);
    const revoked = await page(executor, question, continuationOf(second.receipt));

    // A page of one edge: node, root and tail, block, address page, edge and endpoint.
    expect(first.receipt).toMatchObject({ records: 7, aggregate: { pages: 1, records: 7, bytes: 0 } });
    expect(second.receipt).toMatchObject({ aggregate: { pages: 2, records: 14 } });
    for (const [refused, cause, aggregate] of [
      [rebound, 'continuation-binding-mismatch', { pages: 1, records: 7, bytes: 0 }],
      [again, 'continuation-consumed', { pages: 1, records: 7, bytes: 0 }],
      [revoked, 'access-denied: revoked', { pages: 2, records: 14, bytes: 0 }],
    ] as const) {
      expect(refused.receipt).toBeInstanceOf(RefusedObservationReceipt);
      expect(refused.receipt).toMatchObject({ cause, records: 0, bytes: 0, aggregate });
    }
  });

  it('asks the access port again on resume, and refuses a resume it denies', async () => {
    const access = new Access(1000, 1);
    const executor = setup(hub(2, 0), access);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    const first = await page(executor, question);

    const resumed = await page(executor, question, continuationOf(first.receipt));

    expect(resumed.receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(resumed.receipt.cause).toBe('access-denied: revoked');
    expect(access.asked.map((request) => [request.question, request.subject])).toEqual([['node.edges-around/v1', 'h'], ['node.edges-around/v1', 'h']]);
  });

  it('refuses every resume after close, without reading', async () => {
    const executor = setup(hub(2, 0));
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    const first = await page(executor, question);
    const consumed = continuationOf((await page(executor, question)).receipt);
    await page(executor, question, consumed);

    executor.close();
    const resumed = await page(executor, question, continuationOf(first.receipt));
    const resumedConsumed = await page(executor, question, consumed);
    const foreign = await page(executor, question, new PageContinuation());

    for (const refused of [resumed, resumedConsumed, foreign]) {
      expect(refused.receipt).toBeInstanceOf(RefusedObservationReceipt);
      expect(refused.receipt).toMatchObject({ cause: 'continuation-session-closed', records: 0 });
    }
    expect(resumed.receipt.aggregate).toMatchObject({ pages: 1, records: 7, bytes: 0 });
    expect(resumedConsumed.receipt.aggregate).toMatchObject({ pages: 1, records: 7, bytes: 0 });
    // No session of this executor is known for a foreign continuation, so its total is the refusal alone.
    expect(foreign.receipt.aggregate).toMatchObject({ pages: 1, records: 0, bytes: 0 });
  });
});

/** Keeps every error-level entry it is given. */
class ErrorLog extends LoggerPort {
  readonly errors: Array<{ readonly message: string; readonly context: LogFields | undefined }> = [];

  override debug(): void {}
  override info(): void {}
  override warn(): void {}
  override error(message: string, context?: LogFields): void {
    this.errors.push({ message, context });
  }
  override child(): LoggerPort {
    return this;
  }
}

/** A store that rejects every read once `failure`, or `rejection` (a value that is not an Error), is set. */
class FailingStore extends InMemoryConeRecordStore {
  failure: Error | null = null;
  rejection: Readonly<{ reason: string }> | null = null;

  override async readRecords(...args: Parameters<InMemoryConeRecordStore['readRecords']>): ReturnType<InMemoryConeRecordStore['readRecords']> {
    if (this.failure !== null) {
      throw this.failure;
    }
    if (this.rejection !== null) {
      return await Promise.reject(this.rejection);
    }
    return await super.readRecords(...args);
  }
}

describe('ConeReadExecutor edgesAround failures and cancellation', () => {
  function over(store: FailingStore): ConeReadExecutor {
    const basis = ConeLaneBasis.ofLane({ lane: 'graph', store, feed: hub(3, 0) });
    return new ConeReadExecutor({ graph: 'graph', access: new Access(), cone: async () => await Promise.resolve(basis) });
  }

  it('ends a page failed, with the session aggregate, when the store becomes unavailable', async () => {
    const store = new FailingStore();
    const executor = over(store);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    const first = await page(executor, question);

    store.failure = new ConeStoreUnavailableError('read a tree', new Error('locked'));
    const second = await page(executor, question, continuationOf(first.receipt));

    expect(second.receipt).toBeInstanceOf(FailedObservationReceipt);
    expect(second.receipt).toMatchObject({ records: 1, aggregate: { pages: 2, records: 8 } });
  });

  it('rethrows a defect that is not an operational failure', async () => {
    const store = new FailingStore();
    const executor = over(store);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    const first = await page(executor, question);

    store.failure = new Error('defect');

    await expect(page(executor, question, continuationOf(first.receipt))).rejects.toThrow('defect');
  });

  it('passes a thrown value that is not an Error through a page unchanged', async () => {
    const thrown = Object.freeze({ reason: 'not an Error' });
    const store = new (class extends InMemoryConeRecordStore {
      override readRecords(): ReturnType<InMemoryConeRecordStore['readRecords']> { return Promise.reject(thrown); }
    })();
    const basis = ConeLaneBasis.ofLane({ lane: 'graph', store, feed: hub(1, 0) });
    const executor = new ConeReadExecutor({ graph: 'graph', access: new Access(), cone: async () => await Promise.resolve(basis) });

    await expect(page(executor, new EdgesAroundQuestion('h'))).rejects.toBe(thrown);
  });

  it('passes a thrown value that is not an Error through a resumed page unchanged, after the basis is open', async () => {
    const store = new FailingStore();
    const executor = over(store);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    const first = await page(executor, question);
    const thrown = Object.freeze({ reason: 'not an Error' });

    store.rejection = thrown;

    await expect(page(executor, question, continuationOf(first.receipt))).rejects.toBe(thrown);
  });

  it('gives a defect on a page nobody iterates to the logger, and settles the page failed', async () => {
    const store = new FailingStore();
    const logger = new ErrorLog();
    const basis = ConeLaneBasis.ofLane({ lane: 'graph', store, feed: hub(3, 0) });
    const executor = new ConeReadExecutor({ graph: 'graph', access: new Access(), cone: async () => await Promise.resolve(basis), logger });
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    const first = await page(executor, question);
    const failure = new Error('private implementation detail');
    store.failure = failure;

    const receipt = await (await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question, continuation: continuationOf(first.receipt) })).receipt;

    expect(receipt).toBeInstanceOf(FailedObservationReceipt);
    expect(logger.errors).toEqual([{
      message: 'A read nobody iterated failed with a defect; its receipt says observation-failed',
      context: { error: failure, graph: 'graph', observer: 'person:reader', purpose: 'tasks:display/v1', question: 'node.edges-around/v1' },
    }]);
  });

  it('settles a page cancelled, with the session aggregate, when iteration stops early', async () => {
    const observation = await over(new FailingStore()).read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EdgesAroundQuestion('h', PageSize.of(3)) });
    for await (const reading of observation) {
      expect(edgeReadingOf(reading).to).toBe('t0');
      break;
    }

    const receipt = await observation.receipt;
    expect(receipt).toBeInstanceOf(CancelledObservationReceipt);
    // The node, root and tail, block, address page, and h>t0 with its endpoint.
    expect(receipt).toMatchObject({ records: 7, aggregate: { pages: 1, records: 7 } });
  });

  it('refuses a cursor at a negative position and a completed receipt without real coverage', () => {
    expect(() => new ConeNeighbourhoodCursor({ direction: 'out', path: 'bad', member: null, owner: 0 })).toThrow(ConeRecordError);
    expect(() => new ConeNeighbourhoodCursor({ direction: 'in', path: '', member: null, owner: 1.5 })).toThrow(ConeRecordError);
    // A string is structurally an empty CompleteCoverage; the runtime check still refuses it.
    expect(() => new CompletedObservationReceipt({ graph: 'g', observer: 'o', purpose: 'p', question: 'q', records: 0, coverage: 'complete' })).toThrow(OpticError);
  });
});
