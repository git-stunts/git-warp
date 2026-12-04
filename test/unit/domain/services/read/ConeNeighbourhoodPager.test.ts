import { describe, expect, it } from 'vitest';
import BudgetExhaustedObservationReceipt from '../../../../../src/domain/api/BudgetExhaustedObservationReceipt.ts';
import CompleteCoverage from '../../../../../src/domain/api/CompleteCoverage.ts';
import CompletedObservationReceipt from '../../../../../src/domain/api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../../../../src/domain/api/ContinuedCoverage.ts';
import EdgesAroundQuestion from '../../../../../src/domain/api/EdgesAroundQuestion.ts';
import FailedObservationReceipt from '../../../../../src/domain/api/FailedObservationReceipt.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticEdgeReading from '../../../../../src/domain/api/OpticEdgeReading.ts';
import type OpticReceipt from '../../../../../src/domain/api/OpticReceipt.ts';
import type PageContinuation from '../../../../../src/domain/api/PageContinuation.ts';
import PageSize from '../../../../../src/domain/api/PageSize.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import { encodeEdgeKey } from '../../../../../src/domain/services/KeyCodec.ts';
import GraphOrdinal from '../../../../../src/domain/retained/GraphOrdinal.ts';
import OrdinalBitmapBlock from '../../../../../src/domain/retained/OrdinalBitmapBlock.ts';
import SelectionDirectoryPage, { SELECTION_DIRECTORY_PAGE_SIZE } from '../../../../../src/domain/retained/SelectionDirectoryPage.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRecordSnapshot from '../../../../../src/domain/services/cone/ConeRecordSnapshot.ts';
import type ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { edgeReadingOf } from '../../../../helpers/opticAnswers.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/** #1052 on the #816 S2 selection plane: the edges-around pager walks adjacency indexes lazily. */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);
const OUT_OF_H = SelectionIndex.adjacency('out', 'h');

class Access extends WarpAccessPort {
  readonly #records: number;

  constructor(records = 100_000) {
    super();
    this.#records = records;
  }

  override authorizeRead(): Promise<WarpReadGrant> {
    return Promise.resolve(new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: this.#records, bytes: 4096, work: 1 }) }));
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read only'));
  }
}

/** Records every key it is asked for, and can replace one record with another value on read. */
class WatchedStore extends InMemoryConeRecordStore {
  readonly read: string[] = [];
  tamper: ((key: ConeRecordKey, snapshot: ConeRecordSnapshot) => ConeRecordSnapshot) | null = null;

  override async readRecords(root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    this.read.push(...keys.map((key) => key.toString()));
    const snapshot = await super.readRecords(root, keys);
    const { tamper } = this;
    return tamper === null ? snapshot : keys.reduce((current, key) => tamper(key, current), snapshot);
  }
}

type Page = { readonly readings: OpticEdgeReading[]; readonly receipt: OpticReceipt };

function over(feed: MemoryConeFeed, store = new WatchedStore(), access = new Access()): ConeReadExecutor {
  const basis = ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
  return new ConeReadExecutor({ graph: 'graph', access, cone: async () => await Promise.resolve(basis) });
}

async function page(executor: ConeReadExecutor, question: EdgesAroundQuestion, continuation: PageContinuation | null = null): Promise<Page> {
  const observation = await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question, continuation });
  const readings: OpticEdgeReading[] = [];
  for await (const reading of observation) {
    readings.push(edgeReadingOf(reading));
  }
  return { readings, receipt: await observation.receipt };
}

async function allPages(executor: ConeReadExecutor, question: EdgesAroundQuestion): Promise<Page[]> {
  const pages = [await page(executor, question)];
  for (let last = pages[0]; last !== undefined && continued(last.receipt) !== null; last = pages.at(-1)) {
    pages.push(await page(executor, question, continued(last.receipt)));
  }
  return pages;
}

function continued(receipt: OpticReceipt): PageContinuation | null {
  return receipt instanceof CompletedObservationReceipt && receipt.coverage instanceof ContinuedCoverage ? receipt.coverage.continuation : null;
}

function names(readings: readonly OpticEdgeReading[]): string[] {
  return readings.map((reading) => `${reading.from}>${reading.to}`);
}

/** `h` and one patch per writer, each adding `target` and the edge `h -> target`. */
function edgesFrom(writers: ReadonlyArray<readonly [string, string]>, feed = new MemoryConeFeed('graph')): MemoryConeFeed {
  feed.append('origin', [new NodeAdd('h', new Dot('origin', 1))]);
  for (const [writer, target] of writers) {
    feed.append(writer, [new NodeAdd(target, new Dot(writer, 1)), new EdgeAdd({ from: 'h', to: target, label: 'links', dot: new Dot(writer, 2) })]);
  }
  return feed;
}

function writerIds(count: number): Array<readonly [string, string]> {
  return Array.from({ length: count }, (_unused, position) => [`w${String(position).padStart(4, '0')}`, `n${String(position)}`] as const);
}

function directoryPage(pageIndex: number): ConeRecordKey {
  return ConeRecordKey.forSelectionDirectoryPage({ index: OUT_OF_H, set: 'edge', pageIndex });
}

/** The key of the `out` index block of `h` that holds the edge add-dot `dot`. */
function blockOf(dot: Dot): string {
  return OrdinalBitmapBlock.emptyOfOrdinal(OUT_OF_H, GraphOrdinal.fromDot('edge', dot), SelectionGeometry.chunks()).key().toString();
}

describe('ConeNeighbourhoodPager on the selection plane', () => {
  it('opens only the edge records a page reaches, not every edge of a hub', async () => {
    const store = new WatchedStore();
    const feed = new MemoryConeFeed('graph');
    const ops: PatchOp[] = [new NodeAdd('h', new Dot('alice', 1))];
    for (let i = 0; i < 40; i += 1) {
      ops.push(new NodeAdd(`t${String(i)}`, new Dot('alice', 2 + 2 * i)), new EdgeAdd({ from: 'h', to: `t${String(i)}`, label: 'links', dot: new Dot('alice', 3 + 2 * i) }));
    }
    feed.append('alice', ops);
    const executor = over(feed, store);
    await page(executor, new EdgesAroundQuestion('h', PageSize.of(1)));
    store.read.length = 0;

    const first = await page(executor, new EdgesAroundQuestion('h', PageSize.of(2)));

    expect(names(first.readings)).toEqual(['h>t0', 'h>t1']);
    expect(continued(first.receipt)).not.toBeNull();
    expect(store.read.filter((key) => key.startsWith('edge/'))).toHaveLength(2);
    expect(first.receipt.records).toBe(1 + 1 + 1 + 1 + 2 * 2);
  });

  it('orders edges by the add-dot of their first member, by writer and then counter, whatever the fold order', async () => {
    const alice = [new NodeAdd('z', new Dot('alice', 1)), new EdgeAdd({ from: 'h', to: 'z', label: 'links', dot: new Dot('alice', 2) })];
    const bob = [new NodeAdd('a', new Dot('bob', 1)), new EdgeAdd({ from: 'h', to: 'a', label: 'links', dot: new Dot('bob', 2) })];
    const orders: string[][] = [];
    for (const [first, second] of [[['alice', alice], ['bob', bob]], [['bob', bob], ['alice', alice]]] as const) {
      const feed = new MemoryConeFeed('graph');
      feed.append('origin', [new NodeAdd('h', new Dot('origin', 1))]);
      const executor = over(feed);
      feed.append(first[0], [...first[1]]);
      await page(executor, new EdgesAroundQuestion('h'));
      feed.append(second[0], [...second[1]]);
      orders.push(names((await page(executor, new EdgesAroundQuestion('h'))).readings));
    }

    expect(orders).toEqual([['h>z', 'h>a'], ['h>z', 'h>a']]);
  });

  it('orders the edges of one patch by counter, not by edge key', async () => {
    const feed = new MemoryConeFeed('graph');
    feed.append('alice', [
      new NodeAdd('h', new Dot('alice', 1)), new NodeAdd('a', new Dot('alice', 2)), new NodeAdd('b', new Dot('alice', 3)),
      new EdgeAdd({ from: 'h', to: 'b', label: 'links', dot: new Dot('alice', 4) }),
      new EdgeAdd({ from: 'h', to: 'a', label: 'links', dot: new Dot('alice', 5) }),
    ]);

    expect(names((await page(over(feed), new EdgesAroundQuestion('h'))).readings)).toEqual(['h>b', 'h>a']);
  });

  it('emits an edge that several writers added once, at its first member, also across pages', async () => {
    const feed = edgesFrom([['alice', 'a'], ['bob', 'b']]);
    feed.append('bob', [new EdgeAdd({ from: 'h', to: 'a', label: 'links', dot: new Dot('bob', 3) })]);
    feed.append('alice', [new EdgeRemove({ from: 'h', to: 'a', label: 'links', observedDots: ['alice:2'] })]);

    const whole = await page(over(feed), new EdgesAroundQuestion('h'));
    const paged = (await allPages(over(feed), new EdgesAroundQuestion('h', PageSize.of(1)))).flatMap((each) => names(each.readings));

    // h>a lives through bob's later add; its first member is still alice's dead add-dot.
    expect(names(whole.readings)).toEqual(['h>a', 'h>b']);
    expect(paged).toEqual(['h>a', 'h>b']);
  });

  it('walks and resumes a directory of more than one page', async () => {
    const writers = writerIds(SELECTION_DIRECTORY_PAGE_SIZE + 2);
    const store = new WatchedStore();
    const executor = over(edgesFrom(writers), store);
    // A first read folds the patches; the fold reads directory pages too, so the count starts after it.
    await page(executor, new EdgesAroundQuestion('h', PageSize.of(1)));
    store.read.length = 0;

    const pages = await allPages(executor, new EdgesAroundQuestion('h', PageSize.of(SELECTION_DIRECTORY_PAGE_SIZE + 1)));

    expect(pages.flatMap((each) => names(each.readings))).toEqual(writers.map(([, target]) => `h>${target}`));
    const last = pages.at(-1)?.receipt;
    expect(last instanceof CompletedObservationReceipt ? last.coverage : null).toBe(CompleteCoverage.INSTANCE);
    // The resumed page starts at the second directory page, and reads no page after a page that is not full.
    expect(store.read.filter((key) => key === directoryPage(1).toString())).toHaveLength(2);
    expect(store.read).not.toContain(directoryPage(2).toString());
  });

  it('reads and charges no block before the resumed member on a resumed page (F-32)', async () => {
    const feed = new MemoryConeFeed('graph');
    // alice's two edges sit in two blocks of one chunk (counters 3 and 2000); bob's edge sits in another chunk.
    feed.append('alice', [
      new NodeAdd('h', new Dot('alice', 1)), new NodeAdd('a', new Dot('alice', 2)),
      new EdgeAdd({ from: 'h', to: 'a', label: 'links', dot: new Dot('alice', 3) }),
    ]);
    feed.append('alice', [new NodeAdd('b', new Dot('alice', 1999)), new EdgeAdd({ from: 'h', to: 'b', label: 'links', dot: new Dot('alice', 2000) })]);
    feed.append('bob', [new NodeAdd('c', new Dot('bob', 1)), new EdgeAdd({ from: 'h', to: 'c', label: 'links', dot: new Dot('bob', 2) })]);
    const store = new WatchedStore();
    const executor = over(feed, store);
    await page(executor, new EdgesAroundQuestion('h', PageSize.of(1)));
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    const placed: ReadonlyArray<readonly [Dot, string]> = [[new Dot('alice', 3), 'alice-0'], [new Dot('alice', 2000), 'alice-1'], [new Dot('bob', 2), 'bob-0']];
    const named = new Map(placed.map(([dot, name]) => [blockOf(dot), name]));
    const blocks: string[][] = [];
    const charged: Array<readonly [number, number]> = [];
    let continuation: PageContinuation | null = null;
    for (let index = 0; index < 3; index += 1) {
      store.read.length = 0;
      const each = await page(executor, question, continuation);
      blocks.push(store.read.flatMap((key) => named.get(key) ?? []));
      charged.push([each.receipt.records, store.read.length]);
      continuation = continued(each.receipt);
    }

    // Each page reads its own member's block and, to see whether more edges follow, the next one; never an earlier one.
    expect(blocks).toEqual([['alice-0', 'alice-1'], ['alice-1', 'bob-0'], ['bob-0']]);
    // Every page charges exactly the records it reads, and a resume costs no more than the first page:
    // node, directory page, block, address page, edge, endpoint, then the next block and address page,
    // or on the last page the empty first `in` directory page.
    expect(charged).toEqual([[8, 8], [8, 8], [7, 7]]);
  });

  it('emits each of two edges that share one legacy add-dot once across pages (#1022, F-33)', async () => {
    const feed = new MemoryConeFeed('graph');
    const shared = new Dot('alice', 4);
    feed.append('alice', [new NodeAdd('h', new Dot('alice', 1)), new NodeAdd('a', new Dot('alice', 2)), new NodeAdd('b', new Dot('alice', 3))]);
    feed.append('alice', [new EdgeAdd({ from: 'h', to: 'a', label: 'links', dot: shared }), new EdgeAdd({ from: 'h', to: 'b', label: 'links', dot: shared })]);

    const pages = await allPages(over(feed), new EdgesAroundQuestion('h', PageSize.of(1)));

    expect(pages.flatMap((each) => names(each.readings))).toEqual(['h>a', 'h>b']);
    expect(pages.at(-1)?.receipt).toBeInstanceOf(CompletedObservationReceipt);
  });

  it('emits the edges of one shared legacy add-dot in edge-key order, not in the order the patch added them (r4800595354)', async () => {
    const feed = new MemoryConeFeed('graph');
    const shared = new Dot('alice', 4);
    feed.append('alice', [new NodeAdd('h', new Dot('alice', 1)), new NodeAdd('a', new Dot('alice', 2)), new NodeAdd('b', new Dot('alice', 3))]);
    feed.append('alice', [new EdgeAdd({ from: 'h', to: 'b', label: 'links', dot: shared }), new EdgeAdd({ from: 'h', to: 'a', label: 'links', dot: shared })]);

    expect(names((await page(over(feed), new EdgesAroundQuestion('h'))).readings)).toEqual(['h>a', 'h>b']);
  });

  it('reads an edge record once for each reached member that names the edge, so one writer can cost more than one read (r4799958489)', async () => {
    const feed = new MemoryConeFeed('graph');
    feed.append('alice', [
      new NodeAdd('h', new Dot('alice', 1)), new NodeAdd('a', new Dot('alice', 2)), new NodeAdd('b', new Dot('alice', 5)),
      new EdgeAdd({ from: 'h', to: 'a', label: 'links', dot: new Dot('alice', 3) }),
    ]);
    // A legacy patch adds h>a again and h>b under one shared add-dot (#1022).
    const shared = new Dot('alice', 4);
    feed.append('alice', [new EdgeAdd({ from: 'h', to: 'a', label: 'links', dot: shared }), new EdgeAdd({ from: 'h', to: 'b', label: 'links', dot: shared })]);
    const store = new WatchedStore();
    const executor = over(feed, store);
    // A first read folds the patches; the count starts after it.
    await page(executor, new EdgesAroundQuestion('h'));
    store.read.length = 0;

    const { readings } = await page(executor, new EdgesAroundQuestion('h'));

    expect(names(readings)).toEqual(['h>a', 'h>b']);
    expect(store.read.filter((key) => key === ConeRecordKey.forEdge(encodeEdgeKey('h', 'a', 'links')).toString())).toHaveLength(2);
  });

  it('reads ahead 4 records after a full page that ends a full out directory page (F-34)', async () => {
    // 256 writers fill out-directory page 0 of h exactly, so page 1 exists and is empty; one in-edge follows.
    const writers = writerIds(SELECTION_DIRECTORY_PAGE_SIZE);
    const feed = edgesFrom(writers);
    feed.append('source', [new NodeAdd('src', new Dot('source', 1)), new EdgeAdd({ from: 'src', to: 'h', label: 'links', dot: new Dot('source', 2) })]);
    const question = new EdgesAroundQuestion('h', PageSize.of(SELECTION_DIRECTORY_PAGE_SIZE));
    // node + out directory page 0 + 256 × (block, address page, edge, endpoint) = 1026 records for the full page.
    const cost = 2 + 4 * SELECTION_DIRECTORY_PAGE_SIZE;

    const short = await page(over(feed, new WatchedStore(), new Access(cost + 3)), question);
    const enough = await page(over(feed, new WatchedStore(), new Access(cost + 4)), question);

    // The read-ahead is the empty out directory page 1, in directory page 0, its first block and that member's address page.
    expect(short.readings).toHaveLength(SELECTION_DIRECTORY_PAGE_SIZE);
    expect(short.receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(short.receipt.records).toBe(cost + 3);
    expect(enough.readings).toHaveLength(SELECTION_DIRECTORY_PAGE_SIZE);
    expect(continued(enough.receipt)).not.toBeNull();
    expect(enough.receipt.records).toBe(cost + 4);
  });

  it('completes a full page at a budget of exactly its records when nothing is left to read ahead (F-34)', async () => {
    const feed = new MemoryConeFeed('graph');
    feed.append('alice', [new NodeAdd('h', new Dot('alice', 1)), new NodeAdd('src', new Dot('alice', 2))]);
    feed.append('alice', [new EdgeAdd({ from: 'src', to: 'h', label: 'links', dot: new Dot('alice', 3) })]);
    // node, absent out directory page 0, in directory page 0, block, address page, edge, endpoint.
    const cost = 7;

    const { readings, receipt } = await page(over(feed, new WatchedStore(), new Access(cost)), new EdgesAroundQuestion('h', PageSize.of(1)));

    // The in directory page is not full, so the walk ends after the last reading without another record.
    expect(names(readings)).toEqual(['src>h']);
    expect(receipt instanceof CompletedObservationReceipt ? receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
    expect(receipt.records).toBe(cost);
  });

  it.each([6, 7])('ends a full page budget-exhausted, with no continuation, when its 2-record read-ahead passes a budget of %i (F-34)', async (records) => {
    const access = new Access(records);

    const { readings, receipt } = await page(over(edgesFrom([['alice', 'a'], ['bob', 'b']]), new WatchedStore(), access), new EdgesAroundQuestion('h', PageSize.of(1)));

    // The page emits its one edge in 6 records; it needs 2 more (bob's block and address page) to know that more follow.
    expect(names(readings)).toEqual(['h>a']);
    expect(receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(receipt.records).toBe(records);
  });

  it.each([
    { records: 1, spent: 1, what: 'the directory page' },
    { records: 2, spent: 2, what: 'the block' },
    { records: 3, spent: 3, what: 'the address page' },
    { records: 5, spent: 5, what: 'the other endpoint' },
  ])('ends budget-exhausted before $what when no record is left for it', async ({ records, spent }) => {
    const { readings, receipt } = await page(over(edgesFrom([['alice', 'a']]), new WatchedStore(), new Access(records)), new EdgesAroundQuestion('h'));

    expect(readings).toEqual([]);
    expect(receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(receipt.records).toBe(spent);
  });

  it('fails closed on a directory that ends on a full page, and on pages out of order', async () => {
    const lost = new WatchedStore();
    const shuffled = new WatchedStore();
    const feed = edgesFrom(writerIds(SELECTION_DIRECTORY_PAGE_SIZE + 1));
    const lostExecutor = over(feed, lost);
    const shuffledExecutor = over(feed, shuffled);
    await page(lostExecutor, new EdgesAroundQuestion('h', PageSize.of(1)));
    await page(shuffledExecutor, new EdgesAroundQuestion('h', PageSize.of(1)));
    lost.tamper = (key, snapshot) => (key.equals(directoryPage(1)) ? new ConeRecordSnapshot(snapshot.records().filter((record) => !record.key().equals(key))) : snapshot);
    let pageZero: SelectionDirectoryPage | null = null;
    shuffled.tamper = (key, snapshot) => {
      const record = snapshot.get(key);
      if (record instanceof SelectionDirectoryPage && key.equals(directoryPage(0))) {
        pageZero = record;
      }
      if (!key.equals(directoryPage(1)) || pageZero === null) {
        return snapshot;
      }
      // A second page that starts with the first page's first chunk.
      return snapshot.with([new SelectionDirectoryPage({ index: OUT_OF_H, set: 'edge', pageIndex: 1, entries: pageZero.entries.slice(0, 1) })]);
    };

    const ended = await page(lostExecutor, new EdgesAroundQuestion('h', PageSize.of(SELECTION_DIRECTORY_PAGE_SIZE + 2)));
    const unordered = await page(shuffledExecutor, new EdgesAroundQuestion('h', PageSize.of(SELECTION_DIRECTORY_PAGE_SIZE + 2)));

    for (const failed of [ended, unordered]) {
      expect(failed.receipt).toBeInstanceOf(FailedObservationReceipt);
      expect(failed.receipt.cause).toBe('E_CONE_RECORD_CORRUPT');
    }
  });

  it('fails closed on a resume whose cursor names a member on a directory page that is missing (r4799958528)', async () => {
    const store = new WatchedStore();
    const executor = over(edgesFrom([['alice', 'a'], ['bob', 'b']]), store);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    const first = await page(executor, question);
    // The continuation names bob's member on out directory page 0; the store then loses that page.
    store.tamper = (key, snapshot) => (key.equals(directoryPage(0)) ? new ConeRecordSnapshot(snapshot.records().filter((record) => !record.key().equals(key))) : snapshot);

    const second = await page(executor, question, continued(first.receipt));

    expect(names(first.readings)).toEqual(['h>a']);
    expect(second.readings).toEqual([]);
    expect(second.receipt).toBeInstanceOf(FailedObservationReceipt);
    expect(second.receipt.cause).toBe('E_CONE_RECORD_CORRUPT');
  });

  it('keeps an absent first directory page valid for a fresh direction, and the budget refusal of a resumed page unchanged', async () => {
    const executor = over(edgesFrom([['alice', 'a'], ['bob', 'b']]), new WatchedStore(), new Access(9));
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    // The first page costs 8: the node, the directory page, alice's block and address page, the edge, its endpoint,
    // and the read-ahead of bob's block and address page.
    const first = await page(executor, question);

    // The resumed page has 1 record left: it reads the node and is refused the directory page.
    const second = await page(executor, question, continued(first.receipt));
    // `h` has no incoming edge, so its `in` directory has no page 0, and a fresh walk ends there.
    const fresh = await page(over(edgesFrom([['alice', 'a']])), new EdgesAroundQuestion('h'));

    expect(second.receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(second.receipt).toMatchObject({ records: 1, aggregate: { pages: 2, records: 9 } });
    expect(names(fresh.readings)).toEqual(['h>a']);
    expect(fresh.receipt instanceof CompletedObservationReceipt ? fresh.receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
  });
});
