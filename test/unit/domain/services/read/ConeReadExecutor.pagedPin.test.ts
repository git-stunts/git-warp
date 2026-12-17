import { describe, expect, it } from 'vitest';
import CompletedObservationReceipt from '../../../../../src/domain/api/CompletedObservationReceipt.ts';
import ContinuedCoverage from '../../../../../src/domain/api/ContinuedCoverage.ts';
import EdgesAroundQuestion from '../../../../../src/domain/api/EdgesAroundQuestion.ts';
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
import PersistenceError from '../../../../../src/domain/errors/PersistenceError.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import type ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import type ConeRecordSnapshot from '../../../../../src/domain/services/cone/ConeRecordSnapshot.ts';
import type ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import type { ConeRecordWalk, ConeWitnessFamily } from '../../../../../src/ports/ConeRecordStorePort.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import { edgeReadingOf } from '../../../../helpers/opticAnswers.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/** #1342: a paged read keeps the basis of its first page alive until its session ends. */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('tasks', 'display', 1);

class Access extends WarpAccessPort {
  override authorizeRead(): Promise<WarpReadGrant | WarpAccessDenied> {
    return Promise.resolve(new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 1000, bytes: 4096, work: 1 }) }));
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read only'));
  }
}

/**
 * A store that models Git pruning: `prune()` drops every records tree that no pin holds, and a
 * read of a dropped tree fails as a missing object.
 */
class PruningStore extends InMemoryConeRecordStore {
  readonly #held = new Map<string, number>();
  readonly #seen = new Set<string>();
  readonly #gone = new Set<string>();
  pinFailure: Error | null = null;

  /** The number of pins that are held now. */
  get livePins(): number {
    return [...this.#held.values()].reduce((sum, count) => sum + count, 0);
  }

  prune(): void {
    for (const revision of this.#seen) {
      if ((this.#held.get(revision) ?? 0) === 0) { this.#gone.add(revision); }
    }
  }

  override async pinReadRoot(root: ConeRoot): Promise<() => Promise<void>> {
    if (this.pinFailure !== null) { throw this.pinFailure; }
    const revision = root.revision();
    const release = await super.pinReadRoot(root);
    this.#held.set(revision, (this.#held.get(revision) ?? 0) + 1);
    let released = false;
    return async () => {
      if (released) { return; }
      released = true;
      this.#held.set(revision, (this.#held.get(revision) ?? 0) - 1);
      await release();
    };
  }

  override async *walkFamily(root: ConeRoot, family: ConeWitnessFamily, charge: () => boolean): ConeRecordWalk {
    this.#touch(root);
    return yield* super.walkFamily(root, family, charge);
  }

  override async readRecords(root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    this.#touch(root);
    return await super.readRecords(root, keys);
  }

  #touch(root: ConeRoot): void {
    if (root.isEmpty()) { return; }
    const revision = root.revision();
    if (this.#gone.has(revision)) {
      throw new PersistenceError('records tree was pruned', PersistenceError.E_MISSING_OBJECT);
    }
    this.#seen.add(revision);
  }
}

function hub(outgoing: number): MemoryConeFeed {
  const feed = new MemoryConeFeed('graph');
  let counter = 1;
  const ops: Array<NodeAdd | EdgeAdd> = [new NodeAdd('h', new Dot('alice', counter))];
  for (let i = 0; i < outgoing; i += 1) {
    ops.push(new NodeAdd(`t${i}`, new Dot('alice', ++counter)));
    ops.push(new EdgeAdd({ from: 'h', to: `t${i}`, label: 'links', dot: new Dot('alice', ++counter) }));
  }
  feed.append('alice', ops);
  return feed;
}

function setup(store: PruningStore) {
  const basis = ConeLaneBasis.ofLane({ lane: 'graph', store, feed: hub(3) });
  return new ConeReadExecutor({ graph: 'graph', access: new Access(), cone: async () => await Promise.resolve(basis) });
}

async function page(executor: ConeReadExecutor, continuation: PageContinuation | null = null): Promise<{ readonly readings: OpticEdgeReading[]; readonly receipt: OpticReceipt }> {
  const observation = await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question: new EdgesAroundQuestion('h', PageSize.of(1)), continuation });
  const readings: OpticEdgeReading[] = [];
  for await (const reading of observation) { readings.push(edgeReadingOf(reading)); }
  return { readings, receipt: await observation.receipt };
}

function continuationOf(receipt: OpticReceipt): PageContinuation {
  if (!(receipt instanceof CompletedObservationReceipt) || !(receipt.coverage instanceof ContinuedCoverage)) {
    throw new TypeError('expected a continued page');
  }
  return receipt.coverage.continuation;
}

describe('ConeReadExecutor pins the basis of a paged read', () => {
  it('reads the first page basis on a resume after Git pruned every unpinned tree', async () => {
    const store = new PruningStore();
    const executor = setup(store);
    const first = await page(executor);
    store.prune();

    const second = await page(executor, continuationOf(first.receipt));

    expect(first.readings.map(reading => reading.to)).toEqual(['t0']);
    expect(second.receipt).toMatchObject({ status: 'completed' });
    expect(second.readings.map(reading => reading.to)).toEqual(['t1']);
  });

  it('releases the pin when the last page completes', async () => {
    const store = new PruningStore();
    const executor = setup(store);
    let step = await page(executor);
    expect(store.livePins).toBe(1);
    step = await page(executor, continuationOf(step.receipt));
    step = await page(executor, continuationOf(step.receipt));
    expect(step.receipt).toMatchObject({ status: 'completed' });
    expect(store.livePins).toBe(0);
  });

  it('releases the pin of an unfinished session when the pins are released at close', async () => {
    const store = new PruningStore();
    const executor = setup(store);
    await page(executor);
    expect(store.livePins).toBe(1);

    executor.close();
    await executor.releasePins();

    expect(store.livePins).toBe(0);
  });

  it('fails with a typed cause before it reads when the pin cannot be taken', async () => {
    const store = new PruningStore();
    store.pinFailure = new PersistenceError('ref io', PersistenceError.E_REF_IO);
    const executor = setup(store);

    const { readings, receipt } = await page(executor);

    expect(readings).toEqual([]);
    expect(receipt).toMatchObject({ status: 'failed', cause: PersistenceError.E_REF_IO, records: 0 });
    expect(store.livePins).toBe(0);
  });
});
