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
import OrdinalChunk from '../../../../../src/domain/retained/OrdinalChunk.ts';
import SelectionDirectoryBranch from '../../../../../src/domain/retained/SelectionDirectoryBranch.ts';
import SelectionDirectoryBucket from '../../../../../src/domain/retained/SelectionDirectoryBucket.ts';
import SelectionDirectoryEntry from '../../../../../src/domain/retained/SelectionDirectoryEntry.ts';
import SelectionDirectoryRoute from '../../../../../src/domain/retained/SelectionDirectoryRoute.ts';
import SelectionDirectoryLayout from '../../../../../src/domain/retained/SelectionDirectoryLayout.ts';
import SelectionGeometry from '../../../../../src/domain/retained/SelectionGeometry.ts';
import SelectionIndex from '../../../../../src/domain/retained/SelectionIndex.ts';
import ConeBasisHead from '../../../../../src/domain/services/cone/ConeBasisHead.ts';
import ConeDotClaim from '../../../../../src/domain/services/cone/ConeDotClaim.ts';
import ConeDotPage from '../../../../../src/domain/services/cone/ConeDotPage.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRecordSnapshot from '../../../../../src/domain/services/cone/ConeRecordSnapshot.ts';
import ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeNeighbourhoodCursor from '../../../../../src/domain/services/read/ConeNeighbourhoodCursor.ts';
import ConeNeighbourhoodPager from '../../../../../src/domain/services/read/ConeNeighbourhoodPager.ts';
import EdgesAroundRule from '../../../../../src/domain/services/read/EdgesAroundRule.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import ReadBudgetStop from '../../../../../src/domain/services/read/ReadBudgetStop.ts';
import ReadMeter from '../../../../../src/domain/services/read/ReadMeter.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import EdgeRemove from '../../../../../src/domain/types/ops/EdgeRemove.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import type { PatchOp } from '../../../../../src/domain/types/ops/unions.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { edgeReadingOf } from '../../../../helpers/opticAnswers.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import { directoryRoots } from '../../../../helpers/selectionDirectoryFixtures.ts';

/** #1052 on the #816 S2 selection plane, over the #1292 directory: the edges-around pager walks adjacency indexes lazily. */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);
const OUT_OF_H = SelectionIndex.adjacency('out', 'h');
const [OUT_HASH, OUT_ORDERED] = directoryRoots({ index: OUT_OF_H, set: 'edge' });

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
  readonly directory: SelectionDirectoryLayout;
  tamper: ((key: ConeRecordKey, snapshot: ConeRecordSnapshot) => ConeRecordSnapshot) | null = null;

  constructor(directory = SelectionDirectoryLayout.CURRENT) {
    super();
    this.directory = directory;
  }

  override async readRecords(root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    this.read.push(...keys.map((key) => key.toString()));
    const snapshot = await super.readRecords(root, keys);
    const { tamper } = this;
    return tamper === null ? snapshot : keys.reduce((current, key) => tamper(key, current), snapshot);
  }
}

type Page = { readonly readings: OpticEdgeReading[]; readonly receipt: OpticReceipt };

function over(feed: MemoryConeFeed, store = new WatchedStore(), access = new Access()): ConeReadExecutor {
  const basis = ConeLaneBasis.ofLane({ lane: 'graph', store, feed, directory: store.directory });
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

async function orderedBuckets(store: WatchedStore): Promise<SelectionDirectoryBucket[]> {
  const basis = (await store.readBasis(ConeBasisHead.forLane('graph')))?.basis.root ?? ConeRoot.empty();
  return store.allRecords(basis).filter((record) => record instanceof SelectionDirectoryBucket)
    .filter(({ address }) => address.order === 'ordinal' && address.directory === OUT_ORDERED.directory)
    .sort((left, right) => left.address.path.localeCompare(right.address.path));
}

/** A tamper that loses the record of `lost`. */
function losing(lost: ConeRecordKey): (key: ConeRecordKey, snapshot: ConeRecordSnapshot) => ConeRecordSnapshot {
  return (key, snapshot) => (key.equals(lost) ? new ConeRecordSnapshot(snapshot.records().filter((record) => !record.key().equals(key))) : snapshot);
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
    // The node, both roots, the block, the address page, and an edge and its endpoint per edge.
    expect(first.receipt.records).toBe(1 + 2 + 1 + 1 + 2 * 2);
  });

  it('reuses hash-directory children reached by several chunks in one bounded page', async () => {
    const store = new WatchedStore();
    const writers = writerIds(48);
    const executor = over(edgesFrom(writers), store);
    await page(executor, new EdgesAroundQuestion('h', PageSize.of(1)));
    store.read.length = 0;

    const result = await page(executor, new EdgesAroundQuestion('h', PageSize.of(16)));
    const hashChildren = new Set([0, 1, 2, 3].map((digit) => OUT_HASH.child(digit).key().toString()));
    const reads = store.read.filter((key) => hashChildren.has(key));

    expect(names(result.readings)).toEqual(writers.slice(0, 16).map(([, node]) => `h>${node}`));
    expect(continued(result.receipt)).not.toBeNull();
    expect(reads.length).toBeGreaterThan(0);
    expect(reads).toEqual([...new Set(reads)]);
    expect(result.receipt.records).toBe(store.read.length);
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

  it('walks and resumes across ordered buckets without opening the earlier bucket again', async () => {
    const writers = writerIds(48);
    const store = new WatchedStore();
    const executor = over(edgesFrom(writers), store);
    await page(executor, new EdgesAroundQuestion('h', PageSize.of(1)));
    const [first, next, later] = await orderedBuckets(store);
    if (first === undefined || next === undefined || later === undefined) {
      throw new Error('the fixture must have at least three ordered buckets');
    }
    const question = new EdgesAroundQuestion('h', PageSize.of(first.entries.length));
    store.read.length = 0;
    const initial = await page(executor, question);
    const firstReads = [...store.read];
    store.read.length = 0;
    const resumed = await page(executor, question, continued(initial.receipt));

    expect(names(initial.readings)).toEqual(writers.slice(0, first.entries.length).map(([, target]) => `h>${target}`));
    expect(firstReads).toContain(first.key().toString());
    expect(firstReads).toContain(next.key().toString());
    expect(firstReads).not.toContain(later.key().toString());
    expect(store.read).not.toContain(first.key().toString());
    expect(store.read).toContain(next.key().toString());
    expect(names(resumed.readings)[0]).toBe(`h>${writers[first.entries.length]?.[1] ?? ''}`);
  });

  it('reads every edge of a directory of more than one bucket once, in order, across pages', async () => {
    const writers = writerIds(48);

    for (const size of [1, 3, 7, writers.length]) {
      const pages = await allPages(over(edgesFrom(writers)), new EdgesAroundQuestion('h', PageSize.of(size)));
      expect(pages.flatMap((each) => names(each.readings))).toEqual(writers.map(([, target]) => `h>${target}`));
      const last = pages.at(-1)?.receipt;
      expect(last instanceof CompletedObservationReceipt ? last.coverage : null).toBe(CompleteCoverage.INSTANCE);
    }
  });

  it('resumes a record-budget stop across ordered buckets at the next edge (R3 F-18)', async () => {
    const writers = writerIds(48);
    const store = new WatchedStore();
    const cone = ConeLaneBasis.ofLane({ lane: 'graph', store, feed: edgesFrom(writers), directory: store.directory });
    await cone.advance();
    const published = await store.readBasis(ConeBasisHead.forLane('graph'));
    const [first, second, later] = await orderedBuckets(store);
    if (published === null || first === undefined || second === undefined || later === undefined) {
      throw new Error('the fixture must have a published basis with at least three ordered buckets');
    }
    const pager = new ConeNeighbourhoodPager({ cone, basis: published.basis, subject: 'h', rule: EdgesAroundRule.INSTANCE });
    const collect = async (from: ConeNeighbourhoodCursor, size: number, meter: ReadMeter) => {
      const iterator = pager.page(from, size, meter);
      const edges: OpticEdgeReading[] = [];
      let next = await iterator.next();
      while (!next.done) {
        edges.push(next.value);
        next = await iterator.next();
      }
      return { edges, end: next.value };
    };
    const start = ConeNeighbourhoodCursor.START;
    const boundary = first.entries.length + second.entries.length;
    const meter = new ReadMeter(100_000);
    const sized = await collect(start, boundary, meter);
    expect(sized.end).toBeInstanceOf(ConeNeighbourhoodCursor);

    const stopped = await collect(start, writers.length, new ReadMeter(meter.spent));
    expect(names(stopped.edges)).toEqual(writers.slice(0, boundary).map(([, target]) => `h>${target}`));
    if (!(stopped.end instanceof ReadBudgetStop)) { throw new Error('expected the record budget to stop the page'); }
    expect(stopped.end.resume.path).toBe(second.address.path);
    store.read.length = 0;
    const resumed = await collect(stopped.end.resume, writers.length, new ReadMeter(100_000));

    expect(names(resumed.edges)).toEqual(writers.slice(boundary).map(([, target]) => `h>${target}`));
    expect(resumed.end).toBe(CompleteCoverage.INSTANCE);
    expect(store.read).not.toContain(first.key().toString());
    expect(store.read).toContain(later.key().toString());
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
    // node, root and tail, block, address page, edge, endpoint, then the next block and address page,
    // or on the last page both roots of the empty `in` directory.
    expect(charged).toEqual([[9, 9], [9, 9], [9, 9]]);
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

  it.each([
    { capacity: 32, readAhead: 4 },
    { capacity: 1, readAhead: 6 },
  ])('charges the root and child records for $readAhead read-ahead records (F-34)', async ({ capacity, readAhead }) => {
    const layout = new SelectionDirectoryLayout(capacity);
    const feed = edgesFrom([['alice', 'a']]);
    for (const [writer, source] of [['source-a', 'one'], ['source-b', 'two']] as const) {
      feed.append(writer, [new NodeAdd(source, new Dot(writer, 1)), new EdgeAdd({ from: source, to: 'h', label: 'links', dot: new Dot(writer, 2) })]);
    }
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    // Node, two out roots, block, address page, edge and endpoint.
    const cost = 7;
    const short = await page(over(feed, new WatchedStore(layout), new Access(cost + readAhead - 1)), question);
    const enough = await page(over(feed, new WatchedStore(layout), new Access(cost + readAhead)), question);

    expect(names(short.readings)).toEqual(['h>a']);
    expect(short.receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(short.receipt.records).toBe(cost + readAhead - 1);
    expect(names(enough.readings)).toEqual(['h>a']);
    expect(continued(enough.receipt)).not.toBeNull();
    expect(enough.receipt.records).toBe(cost + readAhead);
  });

  it('reads ahead only the in roots, 2 records, after a full page that ends the out directory of a node with no in directory (F-34, R3 F-20)', async () => {
    const writers: Array<readonly [string, string]> = [['alice', 'a'], ['bob', 'b']];
    const question = new EdgesAroundQuestion('h', PageSize.of(writers.length));
    const cost = 1 + 2 + 4 * writers.length;

    const short = await page(over(edgesFrom(writers), new WatchedStore(), new Access(cost + 1)), question);
    const enough = await page(over(edgesFrom(writers), new WatchedStore(), new Access(cost + 2)), question);

    expect(short.readings).toHaveLength(writers.length);
    expect(short.receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    // The root and tail are charged together, so one record short of them spends neither.
    expect(short.receipt.records).toBe(cost);
    expect(enough.receipt instanceof CompletedObservationReceipt ? enough.receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
    expect(enough.receipt.records).toBe(cost + 2);
  });

  it('reads ahead one record less when the page already read the next member\'s address page (F-34, R3 F-20)', async () => {
    // alice's out edge (dot 2) and her in edge (dot 3) lie in one dot page, so the in member's address page is already read.
    const feed = edgesFrom([['alice', 'a']]);
    feed.append('alice', [new NodeAdd('src', new Dot('alice', 3)), new EdgeAdd({ from: 'src', to: 'h', label: 'links', dot: new Dot('alice', 4) })]);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    // node + out roots + block, address page, edge, endpoint.
    const cost = 1 + 2 + 4;

    const short = await page(over(feed, new WatchedStore(), new Access(cost + 2)), question);
    const enough = await page(over(feed, new WatchedStore(), new Access(cost + 3)), question);

    // The read-ahead is the in roots and that member's block: 3, not 4.
    expect(short.receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(short.receipt.records).toBe(cost + 2);
    expect(continued(enough.receipt)).not.toBeNull();
    expect(enough.receipt.records).toBe(cost + 3);
  });

  it('completes a full page at a budget of exactly its records when nothing is left to read ahead (F-34)', async () => {
    const feed = new MemoryConeFeed('graph');
    feed.append('alice', [new NodeAdd('h', new Dot('alice', 1)), new NodeAdd('src', new Dot('alice', 2))]);
    feed.append('alice', [new EdgeAdd({ from: 'src', to: 'h', label: 'links', dot: new Dot('alice', 3) })]);
    // node, absent out roots, in roots, block, address page, edge, endpoint.
    const cost = 9;

    const { readings, receipt } = await page(over(feed, new WatchedStore(), new Access(cost)), new EdgesAroundQuestion('h', PageSize.of(1)));

    // The in tail is the last leaf, so the walk ends after the last reading without another record.
    expect(names(readings)).toEqual(['src>h']);
    expect(receipt instanceof CompletedObservationReceipt ? receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
    expect(receipt.records).toBe(cost);
  });

  it.each([8, 9])('skips an empty mask during read-ahead within a budget of %i (R3 F-21)', async (records) => {
    const store = new WatchedStore();
    const feed = edgesFrom([['alice', 'a'], ['bob', 'b'], ['carol', 'c']]);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    await page(over(feed, store), question);
    store.read.length = 0;
    store.tamper = (key, snapshot) => {
      if (!key.equals(OUT_HASH.key())) { return snapshot; }
      const bucket = snapshot.get(key);
      if (!(bucket instanceof SelectionDirectoryBucket)) { throw new Error('fixture must have one hash bucket'); }
      const entries = bucket.entries.map((entry) => entry.chunk.segment.writerId === 'bob' ? entry.withoutLiveBlock(0) : entry);
      return snapshot.with([new SelectionDirectoryBucket(bucket.address, entries)]);
    };

    const { readings, receipt } = await page(over(feed, store, new Access(records)), question);

    expect(names(readings)).toEqual(['h>a']);
    expect(store.read).not.toContain(blockOf(new Dot('bob', 2)));
    expect(store.read).toContain(blockOf(new Dot('carol', 2)));
    expect(receipt.records).toBe(records);
    expect(receipt.records).toBe(store.read.length);
    if (records === 8) {
      expect(receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    } else {
      expect(continued(receipt)).not.toBeNull();
    }
  });

  it('fails during read-ahead when a member has no incident owner (R3 F-21)', async () => {
    const store = new WatchedStore();
    const feed = edgesFrom([['alice', 'a'], ['bob', 'b'], ['carol', 'c']]);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    await page(over(feed, store), question);
    store.read.length = 0;
    const unrelated = ConeDotClaim.none().withOwner(encodeEdgeKey('a', 'b', 'links'));
    const bob = ConeDotPage.empty('edge', 'bob', 0).withClaim(2, unrelated);
    store.tamper = (key, snapshot) => key.equals(bob.key()) ? snapshot.with([bob]) : snapshot;

    const { readings, receipt } = await page(over(feed, store, new Access(9)), question);

    expect(names(readings)).toEqual(['h>a']);
    expect(receipt).toBeInstanceOf(FailedObservationReceipt);
    expect(receipt.records).toBe(9);
    expect(receipt.records).toBe(store.read.length);
    expect(store.read).not.toContain(blockOf(new Dot('carol', 2)));
  });

  it.each([7, 8])('ends a full page budget-exhausted, with no continuation, when its 2-record read-ahead passes a budget of %i (F-34)', async (records) => {
    const access = new Access(records);

    const { readings, receipt } = await page(over(edgesFrom([['alice', 'a'], ['bob', 'b']]), new WatchedStore(), access), new EdgesAroundQuestion('h', PageSize.of(1)));

    // The page emits its one edge in 7 records; it needs 2 more (bob's block and address page) to know that more follow.
    expect(names(readings)).toEqual(['h>a']);
    expect(receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(receipt.records).toBe(records);
  });

  it.each([
    { records: 1, spent: 1, what: 'both roots' },
    { records: 2, spent: 1, what: 'both roots, which it charges together' },
    { records: 3, spent: 3, what: 'the block' },
    { records: 4, spent: 4, what: 'the address page' },
    { records: 6, spent: 6, what: 'the other endpoint' },
  ])('ends budget-exhausted before $what when no record is left for it', async ({ records, spent }) => {
    const feed = edgesFrom([['alice', 'a']]);
    const store = new WatchedStore();
    const cone = ConeLaneBasis.ofLane({ lane: 'graph', store, feed, directory: store.directory });
    await cone.advance();
    store.read.length = 0;

    const question = new EdgesAroundQuestion('h');
    const { readings, receipt } = await page(over(feed, store, new Access(records)), question);
    const rootKeys = [OUT_HASH.key().toString(), OUT_ORDERED.key().toString()];

    expect(readings).toEqual([]);
    expect(receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(receipt.records).toBe(spent);
    expect(store.read.filter((key) => rootKeys.includes(key))).toEqual(records < 3 ? [] : rootKeys);
  });

  it.each([3, 4])('charges a listed bucket before reading it under a budget of %i', async (records) => {
    const layout = new SelectionDirectoryLayout(1);
    const feed = edgesFrom([['alice', 'a'], ['bob', 'b']]);
    const store = new WatchedStore(layout);
    const cone = ConeLaneBasis.ofLane({ lane: 'graph', store, feed, directory: layout });
    await cone.advance();
    const [first] = await orderedBuckets(store);
    if (first === undefined) { throw new Error('fixture must contain an ordered bucket'); }
    store.read.length = 0;
    const { readings, receipt } = await page(over(feed, store, new Access(records)), new EdgesAroundQuestion('h'));

    expect(readings).toEqual([]);
    expect(receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(receipt.records).toBe(records);
    expect(store.read.includes(first.key().toString())).toBe(records > 3);
  });

  it('fails closed on a lost root, lost child, or a root that advertises absent children', async () => {
    const writers = writerIds(48);
    const feed = edgesFrom(writers);
    const store = new WatchedStore();
    const executor = over(feed, store);
    await page(executor, new EdgesAroundQuestion('h', PageSize.of(1)));
    const [first] = await orderedBuckets(store);
    if (first === undefined) { throw new Error('fixture must contain an ordered bucket'); }
    const forged = new SelectionDirectoryBranch(OUT_ORDERED, '', [24, 24, 0, 0]);
    const tampers = [
      losing(first.key()), losing(OUT_ORDERED.key()), losing(OUT_HASH.key()),
      (key: ConeRecordKey, snapshot: ConeRecordSnapshot): ConeRecordSnapshot => (key.equals(OUT_ORDERED.key()) ? snapshot.with([forged]) : snapshot),
    ];

    for (const tamper of tampers) {
      store.tamper = tamper;
      const failed = await page(executor, new EdgesAroundQuestion('h', PageSize.of(writers.length)));
      expect(failed.readings).toEqual([]);
      expect(failed.receipt).toBeInstanceOf(FailedObservationReceipt);
      expect(failed.receipt.cause).toBe('E_CONE_RECORD_CORRUPT');
    }
  });

  it('refuses an ordered root that omits a chunk still present in the hash directory', async () => {
    const store = new WatchedStore();
    const executor = over(edgesFrom([['alice', 'a'], ['bob', 'b']]), store);
    const question = new EdgesAroundQuestion('h');
    expect(names((await page(executor, question)).readings)).toEqual(['h>a', 'h>b']);
    store.tamper = (key, snapshot) => {
      if (!key.equals(OUT_ORDERED.key())) { return snapshot; }
      const bucket = snapshot.get(key);
      if (!(bucket instanceof SelectionDirectoryBucket) || bucket.entries.length !== 2) {
        throw new Error('fixture must have two chunks in one ordered bucket');
      }
      return snapshot.with([new SelectionDirectoryBucket(bucket.address, bucket.entries.slice(0, 1))]);
    };

    const { receipt } = await page(executor, question);
    expect(receipt).toBeInstanceOf(FailedObservationReceipt);
    expect(receipt.cause).toBe('E_CONE_RECORD_CORRUPT');
  });

  it('refuses an incomplete ordered child reached after resuming a page', async () => {
    const writers = writerIds(12);
    const store = new WatchedStore(new SelectionDirectoryLayout(2));
    const executor = over(edgesFrom(writers), store);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    const initial = await page(executor, question);
    expect(names(initial.readings)).toEqual(['h>n0']);
    const firstResume = continued(initial.receipt);
    expect(firstResume).not.toBeNull();
    const [, ...later] = await orderedBuckets(store);
    const bucket = later.find((candidate) => candidate.entries.length === 2);
    if (bucket === undefined) { throw new Error('fixture must have a later bucket with two chunks'); }
    const missingLastChunk = new SelectionDirectoryBucket(bucket.address, bucket.entries.slice(0, 1));
    store.tamper = (key, snapshot) => key.equals(bucket.key()) ? snapshot.with([missingLastChunk]) : snapshot;

    let resumed = await page(executor, question, firstResume);
    for (let index = 0; index < writers.length; index += 1) {
      const next = continued(resumed.receipt);
      if (next === null) { break; }
      resumed = await page(executor, question, next);
    }
    expect(resumed.receipt).toBeInstanceOf(FailedObservationReceipt);
    expect(resumed.receipt.cause).toBe('E_CONE_RECORD_CORRUPT');
  });

  it.each(['bucket', 'branch'])('fails before reading an ordered chunk whose hash %s omits its mask', async (shape) => {
    const store = new WatchedStore();
    const executor = over(edgesFrom([['alice', 'a'], ['bob', 'b']]), store);
    const question = new EdgesAroundQuestion('h');
    await page(executor, question);
    store.read.length = 0;
    store.tamper = (key, snapshot) => {
      if (!key.equals(OUT_HASH.key())) { return snapshot; }
      const bucket = snapshot.get(key);
      if (!(bucket instanceof SelectionDirectoryBucket)) { throw new Error('fixture must have one hash bucket'); }
      const [first, second] = bucket.entries;
      if (first === undefined || second === undefined) { throw new Error('fixture must have two chunks'); }
      const digit = Number(SelectionDirectoryRoute.of(first.chunk, 'hash')[0]);
      // Preserve the root count so a missing mask must be caught by chunk identity.
      const unrelated = OrdinalChunk.of(GraphOrdinal.fromDot('edge', new Dot('zane', 2)), SelectionGeometry.chunks());
      const damaged = shape === 'bucket' ? new SelectionDirectoryBucket(bucket.address, [second, new SelectionDirectoryEntry({ chunk: unrelated, liveBlocks: 1n })])
        : new SelectionDirectoryBranch(bucket.address, '', Array.from({ length: 4 }, (_unused, slot) => slot === digit || slot === (digit + 1) % 4 ? 0 : 1));
      return snapshot.with([damaged]);
    };

    const failed = await page(executor, question);
    expect(failed.readings).toEqual([]);
    expect(failed.receipt).toBeInstanceOf(FailedObservationReceipt);
    expect(failed.receipt.cause).toBe('E_CONE_RECORD_CORRUPT');
    expect(store.read).toEqual([ConeRecordKey.forNode('h').toString(), OUT_HASH.key().toString(), OUT_ORDERED.key().toString()]);
  });

  it('fails closed on a resume whose ordered root is missing (r4799958528)', async () => {
    const store = new WatchedStore();
    const executor = over(edgesFrom([['alice', 'a'], ['bob', 'b']]), store);
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    const first = await page(executor, question);
    // The continuation names bob's member in the out directory.
    store.tamper = losing(OUT_ORDERED.key());

    const second = await page(executor, question, continued(first.receipt));

    expect(names(first.readings)).toEqual(['h>a']);
    expect(second.readings).toEqual([]);
    expect(second.receipt).toBeInstanceOf(FailedObservationReceipt);
    expect(second.receipt.cause).toBe('E_CONE_RECORD_CORRUPT');
  });

  it('keeps an absent directory valid for a fresh direction, and the budget refusal of a resumed page unchanged', async () => {
    const executor = over(edgesFrom([['alice', 'a'], ['bob', 'b']]), new WatchedStore(), new Access(10));
    const question = new EdgesAroundQuestion('h', PageSize.of(1));
    // The first page costs 9: the node, both roots, alice's block and address page, the edge, its endpoint,
    // and the read-ahead of bob's block and address page.
    const first = await page(executor, question);

    // The resumed page has 1 record left: it reads the node and is refused both roots.
    const second = await page(executor, question, continued(first.receipt));
    // `h` has no incoming edge, so its `in` directory has no root and no tail, and a fresh walk ends there.
    const fresh = await page(over(edgesFrom([['alice', 'a']])), new EdgesAroundQuestion('h'));

    expect(second.receipt).toBeInstanceOf(BudgetExhaustedObservationReceipt);
    expect(second.receipt).toMatchObject({ records: 1, aggregate: { pages: 2, records: 10 } });
    expect(names(fresh.readings)).toEqual(['h>a']);
    expect(fresh.receipt instanceof CompletedObservationReceipt ? fresh.receipt.coverage : null).toBe(CompleteCoverage.INSTANCE);
  });
});
