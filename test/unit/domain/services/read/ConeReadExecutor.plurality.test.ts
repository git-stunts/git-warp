import { afterEach, describe, expect, it, vi } from 'vitest';
import { nodeReadingOf } from '../../../../helpers/opticAnswers.ts';
import ConcurrentValue from '../../../../../src/domain/api/ConcurrentValue.ts';
import LifecyclePlurality from '../../../../../src/domain/api/LifecyclePlurality.ts';
import NodePropertyQuestion from '../../../../../src/domain/api/NodePropertyQuestion.ts';
import NodeQuestion from '../../../../../src/domain/api/NodeQuestion.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticQuestion from '../../../../../src/domain/api/OpticQuestion.ts';
import type OpticReading from '../../../../../src/domain/api/OpticReading.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import RegisterPlurality from '../../../../../src/domain/api/RegisterPlurality.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeConcurrency, { type ConeConcurrencySets } from '../../../../../src/domain/services/cone/ConeConcurrency.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeNodeRecord from '../../../../../src/domain/services/cone/ConeNodeRecord.ts';
import type ConeRecordKey from '../../../../../src/domain/services/cone/ConeRecordKey.ts';
import ConeRecordSnapshot from '../../../../../src/domain/services/cone/ConeRecordSnapshot.ts';
import type ConeRoot from '../../../../../src/domain/services/cone/ConeRoot.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

/**
 * #1052: a reading reports the concurrency behind its answer. A register whose value raced
 * other writes reports RegisterPlurality; a delete raced by an edit reports LifecyclePlurality.
 * With nothing raced, the reading reports no plurality and decodes no sibling set.
 */
const OBSERVER = ObserverIdentity.of('person', 'reader');
const PURPOSE = Purpose.of('todos', 'display', 1);

class OpenAccess extends WarpAccessPort {
  override authorizeRead(): Promise<WarpReadGrant> {
    return Promise.resolve(new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 1, bytes: 4096, work: 1 }) }));
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read only'));
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Once `defer()` is called, serves each node record as a stored record would load:
 * its concurrency is built from `{ hint, load }`, and `loads` counts each decode.
 */
class DeferredConcurrencyStore extends InMemoryConeRecordStore {
  #deferring = false;
  loads = 0;

  defer(): void {
    this.#deferring = true;
  }

  override async readRecords(root: ConeRoot, keys: readonly ConeRecordKey[]): Promise<ConeRecordSnapshot> {
    const snapshot = await super.readRecords(root, keys);
    if (!this.#deferring) {
      return snapshot;
    }
    return new ConeRecordSnapshot(snapshot.records().map((record) => (record instanceof ConeNodeRecord ? this.#deferred(record) : record)));
  }

  #deferred(record: ConeNodeRecord): ConeNodeRecord {
    const sets: ConeConcurrencySets = { registers: record.concurrency.registers, lifecycle: record.concurrency.lifecycle };
    const load = (): ConeConcurrencySets => {
      this.loads += 1;
      return sets;
    };
    return record.withConcurrency(new ConeConcurrency({ hint: record.concurrency.hint(), load }));
  }
}

function executorOver(feed: MemoryConeFeed, store: InMemoryConeRecordStore = new InMemoryConeRecordStore()): ConeReadExecutor {
  const basis = ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
  return new ConeReadExecutor({ graph: 'graph', access: new OpenAccess(), cone: async () => await Promise.resolve(basis) });
}

async function readingOf(executor: ConeReadExecutor, question: OpticQuestion): Promise<OpticReading | undefined> {
  const readings: OpticReading[] = [];
  for await (const reading of await executor.read({ observer: OBSERVER, purpose: PURPOSE, budget: null, question })) {
    readings.push(nodeReadingOf(reading));
  }
  return readings[0];
}

/** Alice adds `todo` and sets its title; Bob sets the title without seeing Alice's write. */
function racedTitle(): MemoryConeFeed {
  const feed = new MemoryConeFeed('graph');
  feed.append('alice', [new NodeAdd('todo', new Dot('alice', 1)), new NodePropSet('todo', 'title', 'from alice')]);
  feed.append('bob', [new NodePropSet('todo', 'title', 'from bob')]);
  return feed;
}

describe('ConeReadExecutor reports plurality', () => {
  it('reports RegisterPlurality on a property read of a raced register, keeping the LWW winner as the value', async () => {
    const reading = await readingOf(executorOver(racedTitle()), new NodePropertyQuestion('todo', 'title'));

    expect(reading?.value).toBe('from bob');
    expect(reading?.plurality).toEqual([new RegisterPlurality({
      subject: 'todo', key: 'title', winner: new ConcurrentValue({ writer: 'bob', value: 'from bob' }),
      siblings: [new ConcurrentValue({ writer: 'alice', value: 'from alice' })], overflow: 0, causality: 'underdetermined',
    })]);
    expect(Object.isFrozen(reading?.plurality)).toBe(true);
  });

  it('reports no register plurality on a presence read or on another key of the raced node', async () => {
    const feed = racedTitle();
    feed.append('alice', [new NodePropSet('todo', 'done', false)]);

    expect((await readingOf(executorOver(feed), new NodeQuestion('todo')))?.plurality).toEqual([]);
    expect((await readingOf(executorOver(feed), new NodePropertyQuestion('todo', 'done')))?.plurality).toEqual([]);
  });

  it('reports LifecyclePlurality when a remove raced an edit, on presence and property reads', async () => {
    const feed = new MemoryConeFeed('graph');
    feed.append('alice', [new NodeAdd('todo', new Dot('alice', 1))]);
    feed.append('alice', [new NodeRemove('todo', ['alice:1'])]);
    feed.append('bob', [new NodePropSet('todo', 'title', 'kept?')]);
    const lifecycle = new LifecyclePlurality({
      element: { kind: 'node', subject: 'todo' }, removedBy: ['alice'], editedBy: ['bob'], overflow: 0, causality: 'underdetermined',
    });

    const presence = await readingOf(executorOver(feed), new NodeQuestion('todo'));
    const property = await readingOf(executorOver(feed), new NodePropertyQuestion('todo', 'title'));

    expect(presence).toMatchObject({ present: false, plurality: [lifecycle] });
    expect(property).toMatchObject({ present: false, value: null, plurality: [lifecycle] });
  });

  it('reports no plurality, and decodes no sibling set, when nothing raced', async () => {
    const feed = new MemoryConeFeed('graph');
    feed.append('alice', [new NodeAdd('todo', new Dot('alice', 1)), new NodePropSet('todo', 'title', 'only')]);
    feed.append('alice', [new NodePropSet('todo', 'title', 'still only')]);
    const executor = executorOver(feed);
    // The first read folds the writes, which builds the sets; later reads only read records.
    await readingOf(executor, new NodeQuestion('todo'));
    const registers = vi.spyOn(ConeConcurrency.prototype, 'register');
    const lifecycle = vi.spyOn(ConeConcurrency.prototype, 'lifecycle', 'get');

    const property = await readingOf(executor, new NodePropertyQuestion('todo', 'title'));
    const presence = await readingOf(executor, new NodeQuestion('todo'));
    const missing = await readingOf(executor, new NodeQuestion('nothing'));

    expect(property).toMatchObject({ value: 'still only', plurality: [] });
    expect(presence?.plurality).toEqual([]);
    expect(missing).toMatchObject({ present: false, plurality: [] });
    expect(registers).not.toHaveBeenCalled();
    expect(lifecycle).not.toHaveBeenCalled();
  });

  it('never calls the stored loader of an unraced record, and calls it for a raced one', async () => {
    const feed = new MemoryConeFeed('graph');
    feed.append('alice', [new NodeAdd('todo', new Dot('alice', 1)), new NodePropSet('todo', 'title', 'only')]);
    feed.append('alice', [new NodePropSet('todo', 'title', 'still only')]);
    feed.append('alice', [new NodeAdd('raced', new Dot('alice', 4)), new NodePropSet('raced', 'title', 'from alice')]);
    feed.append('bob', [new NodePropSet('raced', 'title', 'from bob')]);
    const store = new DeferredConcurrencyStore();
    const executor = executorOver(feed, store);
    // The first read folds the writes into stored records; later reads load them from the store.
    await readingOf(executor, new NodeQuestion('todo'));
    store.defer();

    const property = await readingOf(executor, new NodePropertyQuestion('todo', 'title'));
    const presence = await readingOf(executor, new NodeQuestion('todo'));

    expect(property).toMatchObject({ value: 'still only', plurality: [] });
    expect(presence?.plurality).toEqual([]);
    expect(store.loads).toBe(0);

    // Control: the same store decodes the sets of a raced register, so the deferral is on the read path.
    const raced = await readingOf(executor, new NodePropertyQuestion('raced', 'title'));

    expect(raced?.plurality).toHaveLength(1);
    expect(store.loads).toBeGreaterThan(0);
  });
});
