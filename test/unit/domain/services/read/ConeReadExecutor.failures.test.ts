import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import ConeExactReader from '../../../../../src/domain/services/read/ConeExactReader.ts';
import OpticEdgeReading from '../../../../../src/domain/api/OpticEdgeReading.ts';
import OpticQuestionError from '../../../../../src/domain/errors/OpticQuestionError.ts';
import Reading, { type ReadingDescriptor } from '../../../../../src/domain/api/Reading.ts';
import WitnessPropertyQuestion from '../../../../../src/domain/api/WitnessPropertyQuestion.ts';
import WitnessSequenceQuestion from '../../../../../src/domain/api/WitnessSequenceQuestion.ts';
import { createManyObserver, createObserver } from '../../../../../src/domain/api/ObserverRuntime.ts';
import { coneObstructionFailure } from '../../../../../src/domain/api/ConeObstructionFailure.ts';
import { readObstructionHints } from '../../../../../src/domain/services/read/ReadOperationalFailure.ts';
import PageSize from '../../../../../src/domain/api/PageSize.ts';
import TraversalAperture from '../../../../../src/domain/api/TraversalAperture.ts';
import TraversalDirection from '../../../../../src/domain/api/TraversalDirection.ts';
import TraversalQuestion from '../../../../../src/domain/api/TraversalQuestion.ts';
import WarpTraversalReadGrant from '../../../../../src/domain/api/WarpTraversalReadGrant.ts';
import CapturedConeBasis from '../../../../../src/domain/services/cone/CapturedConeBasis.ts';
import ConeCapturedBasisObstruction from '../../../../../src/domain/services/cone/ConeCapturedBasisObstruction.ts';
import ConeContendedObstruction from '../../../../../src/domain/services/cone/ConeContendedObstruction.ts';
import ConeWriterDivergedObstruction from '../../../../../src/domain/services/cone/ConeWriterDivergedObstruction.ts';
import type ReadPager from '../../../../../src/domain/services/read/ReadPager.ts';
import EntityInventoryQuestion from '../../../../../src/domain/api/EntityInventoryQuestion.ts';
import ReadAccounting from '../../../../../src/domain/api/ReadAccounting.ts';
import PageContinuation from '../../../../../src/domain/api/PageContinuation.ts';
import WarpReadRequest from '../../../../../src/domain/api/WarpReadRequest.ts';
import PagerSession from '../../../../../src/domain/services/read/PagerSession.ts';
import ReadPageSessions from '../../../../../src/domain/services/read/ReadPageSessions.ts';
import RetainedConeRead from '../../../../../src/domain/services/read/RetainedConeRead.ts';
import nodeCrypto from '../../../../../src/infrastructure/adapters/NodeCryptoSingleton.ts';
import { describe, expect, it, vi } from 'vitest';
import { nodeReadingOf } from '../../../../helpers/opticAnswers.ts';
import NodeQuestion from '../../../../../src/domain/api/NodeQuestion.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticObservation from '../../../../../src/domain/api/OpticObservation.ts';
import type OpticReading from '../../../../../src/domain/api/OpticReading.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import ConeRecordError from '../../../../../src/domain/errors/ConeRecordError.ts';
import ConeStoreUnavailableError from '../../../../../src/domain/errors/ConeStoreUnavailableError.ts';
import DerivedBasisRebuildRequiredError from '../../../../../src/domain/errors/DerivedBasisRebuildRequiredError.ts';
import PersistenceError from '../../../../../src/domain/errors/PersistenceError.ts';
import StrandError from '../../../../../src/domain/errors/StrandError.ts';
import SyncError from '../../../../../src/domain/errors/SyncError.ts';
import WarpError from '../../../../../src/domain/errors/WarpError.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import type ConeRecordSnapshot from '../../../../../src/domain/services/cone/ConeRecordSnapshot.ts';
import type StoredConeBasis from '../../../../../src/domain/services/cone/StoredConeBasis.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import type LogFields from '../../../../../src/domain/types/log/LogFields.ts';
import LoggerPort from '../../../../../src/ports/LoggerPort.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';
import type { WriterTipsOptions } from '../../../../../src/ports/ConePatchFeedPort.ts';

const REQUEST = {
  observer: ObserverIdentity.of('person', 'reader'), purpose: Purpose.of('todos', 'display', 1),
  budget: null, question: new NodeQuestion('todo'),
};
const GRANT = new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 1, bytes: 4096, work: 1 }) });

function access(decision: WarpReadGrant | WarpAccessDenied): WarpAccessPort {
  return new (class extends WarpAccessPort {
    override authorizeRead(): Promise<WarpReadGrant | WarpAccessDenied> { return Promise.resolve(decision); }
    override authorizeWrite(): Promise<WarpAccessDenied> { return Promise.resolve(new WarpAccessDenied('read only')); }
  })();
}

function cone(store: InMemoryConeRecordStore): ConeLaneBasis {
  return ConeLaneBasis.ofLane({ lane: 'graph', store, feed: new MemoryConeFeed('graph') });
}

/** A writer publishes one more patch each time the tips are sampled, so no two samples agree. */
class MovingTipFeed extends MemoryConeFeed {
  samples = 0;

  override async writerTips(lane: string, options?: WriterTipsOptions): Promise<ReadonlyMap<string, string>> {
    this.samples += 1;
    this.append('alice', [new NodeAdd(`todo-${this.samples}`, new Dot('alice', this.samples))]);
    return await super.writerTips(lane, options);
  }
}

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

async function collected(observation: OpticObservation): Promise<OpticReading[]> {
  const readings: OpticReading[] = [];
  for await (const reading of observation) { readings.push(nodeReadingOf(reading)); }
  return readings;
}

describe('ConeReadExecutor operational failures', () => {
  it('authorizes a frozen property request and returns that same subject and key', async () => {
    const policy = access(GRANT);
    const authorize = vi.spyOn(policy, 'authorizeRead');
    const subject = vi.fn(() => 'todo');
    const key = vi.fn(() => 'title');
    class CountedProperty extends Reading {
      override get descriptor(): ReadingDescriptor {
        return { kind: 'property.get', get subject() { return subject(); }, get key() { return key(); } };
      }
    }
    const target = new CountedProperty(Reading.property({ subject: 'todo', key: 'title' }).descriptor);
    const question = new WitnessSequenceQuestion(createManyObserver({ id: 'todos.titles', version: 1, purpose: REQUEST.purpose }, () => [target], () => null));
    const executor = new ConeReadExecutor({ graph: 'graph', access: policy, cone: () => Promise.resolve(cone(new InMemoryConeRecordStore())) });
    const observation = await executor.read({ ...REQUEST, question });
    const answers = await Array.fromAsync(observation);
    const request = authorize.mock.calls[1]?.[0];
    expect(Object.isFrozen(request)).toBe(true);
    expect(request).toMatchObject({
      graph: 'graph', observer: REQUEST.observer, purpose: REQUEST.purpose,
      question: 'todos.titles/v1', subject: 'todo', key: 'title', witnessScope: null, projection: null,
    });
    expect(answers).toMatchObject([{ subject: 'todo', key: 'title', present: false }]);
    expect(subject).toHaveBeenCalledOnce();
    expect(key).toHaveBeenCalledOnce();
  });

  it('closes a sequence producer at its granted last record before requesting another target', async () => {
    const closed = vi.fn();
    function* targets() {
      try {
        yield Reading.property({ subject: 'todo', key: 'title' });
        throw new Error('the producer was pulled past its granted record');
      } finally {
        closed();
      }
    }
    const question = new WitnessSequenceQuestion(createManyObserver({ id: 'todos.titles', version: 1, purpose: REQUEST.purpose }, targets, () => null));
    const policy = access(GRANT);
    const executor = new ConeReadExecutor({ graph: 'graph', access: policy, cone: () => Promise.resolve(cone(new InMemoryConeRecordStore())) });
    const observation = await executor.read({ ...REQUEST, question });
    expect(await Array.fromAsync(observation)).toMatchObject([{ subject: 'todo', present: false }]);
    expect(await observation.receipt).toMatchObject({ status: 'budget-exhausted', records: 1 });
    expect(closed).toHaveBeenCalledOnce();
    vi.spyOn(policy, 'authorizeRead').mockResolvedValue(new WarpReadGrant({ authority: 'reader', budget: ReadBudget.of({ records: 2, bytes: 4096, work: 2 }) }));
    const ample = await executor.read({ ...REQUEST, question });
    await expect(Array.fromAsync(ample)).rejects.toThrow('the producer was pulled past its granted record');
    expect(closed).toHaveBeenCalledTimes(2);
  });

  it('rejects an inconsistent property trace before calling the declared decoder', async () => {
    const decode = vi.fn(() => null);
    const target = Reading.property({ subject: 'todo', key: 'title' });
    const question = new WitnessPropertyQuestion(createObserver({ id: 'todos.title', version: 1, purpose: REQUEST.purpose }, target, decode));
    const executor = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: () => Promise.resolve(cone(new InMemoryConeRecordStore())) });
    const observation = await executor.read({ ...REQUEST, question });
    const wrong = new OpticEdgeReading({ from: 'todo', to: 'other', label: 'next', present: true });
    const answer = vi.spyOn(ConeExactReader, 'answer').mockResolvedValueOnce(wrong);
    try {
      await expect(observation[Symbol.asyncIterator]().next()).rejects.toThrow(OpticQuestionError);
      expect(decode).not.toHaveBeenCalled();
    } finally {
      answer.mockRestore();
    }
  });

  it('offers a read retry when writer tips keep moving and exhaust the acquisition attempts', async () => {
    const store = new InMemoryConeRecordStore();
    const feed = new MovingTipFeed('graph');
    const lane = ConeLaneBasis.ofLane({ lane: 'graph', store, feed });
    const executor = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: () => Promise.resolve(lane) });

    const observation = await executor.read(REQUEST);
    expect(await observation.receipt).toMatchObject({
      status: 'failed',
      cause: 'cone_contended',
      repairHints: [{ code: 'retry_read', message: 'Concurrent changes interrupted the read. Retry the read.' }],
    });
    expect(feed.samples).toBeGreaterThan(1);
  });

  it('does not open a cone capability before access grants the read', async () => {
    let openings = 0;
    const openCone = async () => {
      openings += 1;
      return await Promise.resolve(cone(new InMemoryConeRecordStore()));
    };
    const denied = new ConeReadExecutor({ graph: 'graph', access: access(new WarpAccessDenied('denied')), cone: openCone });
    expect((await (await denied.read(REQUEST)).receipt).status).toBe('refused');
    expect(openings).toBe(0);
    const granted = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: openCone });
    expect((await (await granted.read(REQUEST)).receipt).status).toBe('completed');
    expect(openings).toBe(1);
  });

  it('fails a retained request before opening the cone when no retention provider is configured', async () => {
    const open = vi.fn<() => Promise<ConeLaneBasis>>();
    const executor = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: open });
    const observation = await executor.read({ ...REQUEST, retention: 'coordinate' });
    expect(await collected(observation)).toEqual([]);
    expect(await observation.receipt).toMatchObject({ status: 'failed', cause: 'retention-unavailable', records: 0 });
    expect(open).not.toHaveBeenCalled();
  });

  it('reports a corrupt record by stable code through iteration and receipt-only drain', async () => {
    const store = new (class extends InMemoryConeRecordStore {
      override readRecords(): Promise<ConeRecordSnapshot> {
        return Promise.reject(new ConeRecordError('private storage detail', { code: 'E_CONE_RECORD_CORRUPT' }));
      }
    })();
    const executor = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: async () => await Promise.resolve(cone(store)) });
    const iterated = await executor.read(REQUEST);
    await expect(collected(iterated)).resolves.toEqual([]);
    const terminal = await iterated.receipt;
    expect(terminal).toMatchObject({ status: 'failed', cause: 'E_CONE_RECORD_CORRUPT', records: 0 });
    expect(await iterated.cancel()).toBe(terminal);
    expect(await (await executor.read(REQUEST)).receipt).toMatchObject({ status: 'failed', cause: 'E_CONE_RECORD_CORRUPT' });
  });

  it.each(['E_STRAND_NOT_FOUND', 'E_STRAND_CORRUPT', 'E_STRAND_GRAPH_MISMATCH', 'E_STRAND_CONE_CEILING'])(
    'settles an unavailable strand basis with its stable code %s', async code => {
      const executor = new ConeReadExecutor({
        graph: 'graph', strandId: 'a'.repeat(64), access: access(GRANT),
        cone: () => Promise.reject(new StrandError('private descriptor detail', { code })),
      });
      const observation = await executor.read(REQUEST);
      expect(await collected(observation)).toEqual([]);
      const terminal = await observation.receipt;
      expect(terminal).toMatchObject({ status: 'failed', cause: code, records: 0, bytes: 0 });
      expect(await observation.cancel()).toBe(terminal);
    },
  );

  it('reports corruption while opening the basis as a decided failed observation', async () => {
    const store = new (class extends InMemoryConeRecordStore {
      override readBasis(): Promise<StoredConeBasis | null> {
        return Promise.reject(new ConeRecordError('bad basis', { code: 'E_CONE_RECORD_CORRUPT' }));
      }
    })();
    const executor = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: async () => await Promise.resolve(cone(store)) });
    const observation = await executor.read(REQUEST);
    expect(await observation.cancel()).toMatchObject({ status: 'failed', cause: 'E_CONE_RECORD_CORRUPT' });
    expect(await collected(observation)).toEqual([]);
  });

  it('returns the rebuild obstruction without readings or charges when the basis is obsolete', async () => {
    const store = new (class extends InMemoryConeRecordStore {
      override readBasis(): Promise<StoredConeBasis | null> {
        return Promise.reject(new DerivedBasisRebuildRequiredError('events'));
      }
    })();
    const executor = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: async () => await Promise.resolve(cone(store)) });
    const observation = await executor.read(REQUEST);
    expect(await collected(observation)).toEqual([]);
    expect(await observation.receipt).toMatchObject({
      status: 'failed', cause: DerivedBasisRebuildRequiredError.CODE, records: 0, bytes: 0,
    });
  });

  it.each([
    new ConeRecordError('old layout', { code: 'E_CONE_LAYOUT_UNSUPPORTED' }),
    new ConeStoreUnavailableError('read a tree', new Error('locked')),
    new SyncError('invalid patch chain', { code: 'E_SYNC_PATCH_HISTORY' }),
    new PersistenceError('missing blob', PersistenceError.E_MISSING_OBJECT),
    new PersistenceError('missing ref', PersistenceError.E_REF_NOT_FOUND),
    new PersistenceError('ref locked', PersistenceError.E_REF_IO),
  ])('returns a stable failed receipt for recognized $code failures', async (failure) => {
    const store = new (class extends InMemoryConeRecordStore {
      override readRecords(): Promise<ConeRecordSnapshot> { return Promise.reject(failure); }
    })();
    const executor = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: async () => await Promise.resolve(cone(store)) });
    const observation = await executor.read(REQUEST);
    await expect(collected(observation)).resolves.toEqual([]);
    expect(await observation.receipt).toMatchObject({ status: 'failed', cause: failure.code });
  });

  it.each(['E_SUBSTRATE_VERSION_UNSUPPORTED', 'E_SUBSTRATE_MARKER_MISSING', 'E_SUBSTRATE_MIGRATION_REQUIRED'])(
    'classifies %s only at the lazy-open boundary', async (code) => {
      const failure = new WarpError('unsupported substrate', code);
      const opening = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: () => Promise.reject(failure) });
      const observation = await opening.read(REQUEST);
      expect(await observation.receipt).toMatchObject({ status: 'failed', cause: code });

      const store = new (class extends InMemoryConeRecordStore {
        override readRecords(): Promise<ConeRecordSnapshot> { return Promise.reject(failure); }
      })();
      const reading = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: async () => await Promise.resolve(cone(store)) });
      await expect(collected(await reading.read(REQUEST))).rejects.toBe(failure);
    },
  );

  it('preserves unexpected failures from opening and advancing a basis', async () => {
    const failure = new ConeRecordError('constructor invariant failed');
    const opening = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: () => Promise.reject(failure) });
    await expect(opening.read(REQUEST)).rejects.toBe(failure);

    const store = new (class extends InMemoryConeRecordStore {
      override readBasis(): Promise<StoredConeBasis | null> { return Promise.reject(failure); }
    })();
    const advancing = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: async () => await Promise.resolve(cone(store)) });
    await expect(advancing.read(REQUEST)).rejects.toBe(failure);
  });

  it.each([
    new Error('private implementation detail'),
    new ConeRecordError('constructor invariant failed'),
    new WarpError('wrong family despite matching code', 'E_CONE_RECORD_CORRUPT'),
    new SyncError('programming error', { code: 'E_SYNC_INTERNAL' }),
    new PersistenceError('programming error', 'E_INTERNAL'),
  ])('preserves unexpected $name exceptions without copying messages into receipts', async (failure) => {
    const store = new (class extends InMemoryConeRecordStore {
      override readRecords(): Promise<ConeRecordSnapshot> { return Promise.reject(failure); }
    })();
    const executor = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: async () => await Promise.resolve(cone(store)) });
    const observation = await executor.read(REQUEST);
    await expect(collected(observation)).rejects.toBe(failure);
    expect(await observation.receipt).toMatchObject({ status: 'failed', cause: 'observation-failed', records: 0 });
  });

  it('passes a thrown value that is not an Error through unchanged, whether the basis opens, advances or is read', async () => {
    const thrown = Object.freeze({ reason: 'not an Error' });
    const opening = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: () => Promise.reject(thrown) });
    const advancing = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: async () => await Promise.resolve(cone(new (class extends InMemoryConeRecordStore {
      override readBasis(): Promise<StoredConeBasis | null> { return Promise.reject(thrown); }
    })())) });
    const reading = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: async () => await Promise.resolve(cone(new (class extends InMemoryConeRecordStore {
      override readRecords(): Promise<ConeRecordSnapshot> { return Promise.reject(thrown); }
    })())) });

    await expect(opening.read(REQUEST)).rejects.toBe(thrown);
    await expect(advancing.read(REQUEST)).rejects.toBe(thrown);
    await expect(collected(await reading.read(REQUEST))).rejects.toBe(thrown);
  });

  it('gives a defect on a read nobody iterates to the logger, with the names its receipt carries', async () => {
    const failure = new Error('private implementation detail');
    const store = new (class extends InMemoryConeRecordStore {
      override readRecords(): Promise<ConeRecordSnapshot> { return Promise.reject(failure); }
    })();
    const logger = new ErrorLog();
    const executor = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: async () => await Promise.resolve(cone(store)), logger });

    expect(await (await executor.read(REQUEST)).receipt).toMatchObject({ status: 'failed', cause: 'observation-failed' });
    expect(logger.errors).toEqual([{
      message: 'A receipt-only read encountered a defect',
      context: { error: failure, graph: 'graph', observer: 'person:reader', purpose: 'todos:display/v1', question: 'node.presence/v1' },
    }]);
  });
});

it('fails a retained request at cone opening or at a resumed session with a missing retained basis', async () => {
  const failure = new ConeStoreUnavailableError('open retained cone', new Error('offline'));
  const open = vi.fn<ConstructorParameters<typeof RetainedConeRead>[0]['open']>();
  const format = {
    encode: vi.fn<() => Uint8Array>(), dependencies: vi.fn<() => []>(),
  };
  const retention = new RetainedConeRead({ open, crypto: nodeCrypto, record: format });
  const executor = new ConeReadExecutor({ graph: 'graph', access: access(GRANT), cone: () => Promise.reject(failure), retention });
  expect(await (await executor.read({ ...REQUEST, retention: 'coordinate' })).receipt).toMatchObject({ status: 'failed', cause: failure.code });
  const question = new EntityInventoryQuestion();
  const request = new WarpReadRequest({ ...REQUEST, graph: 'graph', question: question.name, subject: null, key: null, retention: 'coordinate' });
  const page = vi.fn<ReadPager<number>['page']>();
  const session = new PagerSession({
    request, budget: GRANT.budget, spent: ReadAccounting.NONE, cursor: 0,
    pager: { page },
  });
  const take = vi.spyOn(ReadPageSessions.prototype, 'take').mockReturnValueOnce(session);
  try {
    const resumed = await executor.read({ ...REQUEST, question, retention: 'coordinate', continuation: new PageContinuation() });
    expect(await resumed.receipt).toMatchObject({ status: 'failed', cause: 'retention-unavailable' });
    expect(open).not.toHaveBeenCalled();
    expect(page).not.toHaveBeenCalled();
  } finally {
    take.mockRestore();
  }
});

it('reports capture-unavailable and read obstruction hints on retained acquisition failures', async () => {
  const open = vi.fn<ConstructorParameters<typeof RetainedConeRead>[0]['open']>();
  const format = { encode: vi.fn<() => Uint8Array>(), dependencies: vi.fn<() => []>() };
  const retention = new RetainedConeRead({ open, crypto: nodeCrypto, record: format });

  const aperture = TraversalAperture.of({ origin: 'todo', direction: TraversalDirection.OUT, maxDepth: 0 });
  const traversalGrant = new WarpTraversalReadGrant({ authority: 'reader', budget: GRANT.budget, aperture });
  const basisCone = cone(new InMemoryConeRecordStore());
  const capture = await CapturedConeBasis.of(nodeCrypto, 'graph', { seedRevision: null, tips: new Map() });
  using storedCapture = vi.spyOn(ConeLaneBasis.prototype, 'storedCapture').mockResolvedValueOnce(new ConeCapturedBasisObstruction());
  const traversalExecutor = new ConeReadExecutor({
    graph: 'graph', access: access(traversalGrant), cone: () => Promise.resolve(basisCone),
    captureTraversal: () => Promise.resolve(capture), retention,
  });
  const capturedFailure = await traversalExecutor.read({
    ...REQUEST, retention: 'coordinate', question: new TraversalQuestion(aperture, PageSize.of(1)),
  });
  expect(await capturedFailure.receipt).toMatchObject({ status: 'failed', cause: 'captured-traversal-unavailable' });
  expect(storedCapture).toHaveBeenCalledOnce();

  const contended = new ConeContendedObstruction('graph', 3);
  const diverged = new ConeWriterDivergedObstruction({ writerId: 'alice', foldedSha: '1'.repeat(40), tipSha: '2'.repeat(40) });
  using retainedObservation = vi.spyOn(ConeLaneBasis.prototype, 'acquireRetainedCurrentObservation')
    .mockResolvedValueOnce(contended)
    .mockResolvedValueOnce(diverged);
  const premiseExecutor = new ConeReadExecutor({
    graph: 'graph', access: access(GRANT), cone: () => Promise.resolve(basisCone), retention,
  });
  const contendedFailure = await premiseExecutor.read({ ...REQUEST, retention: 'coordinate' });
  expect(await contendedFailure.receipt).toMatchObject({
    status: 'failed', cause: coneObstructionFailure(contended).reason, repairHints: readObstructionHints(contended),
  });
  const divergedFailure = await premiseExecutor.read({ ...REQUEST, retention: 'coordinate' });
  expect(await divergedFailure.receipt).toMatchObject({
    status: 'failed', cause: coneObstructionFailure(diverged).reason, repairHints: [],
  });
  expect(retainedObservation).toHaveBeenCalledTimes(2);
});

it('reports an unseen defect on a receipt-only retained zero-depth traversal', async () => {
  const defect = new Error('custody open defect');
  const open = vi.fn<ConstructorParameters<typeof RetainedConeRead>[0]['open']>().mockRejectedValue(defect);
  const format = { encode: vi.fn<() => Uint8Array>(), dependencies: vi.fn<() => []>() };
  const retention = new RetainedConeRead({ open, crypto: nodeCrypto, record: format });
  const logger = new ErrorLog();
  const aperture = TraversalAperture.of({ origin: 'todo', direction: TraversalDirection.OUT, maxDepth: 0 });
  const traversalGrant = new WarpTraversalReadGrant({ authority: 'reader', budget: GRANT.budget, aperture });
  const basisCone = cone(new InMemoryConeRecordStore());
  const capture = await CapturedConeBasis.of(nodeCrypto, 'graph', { seedRevision: null, tips: new Map() });
  const executor = new ConeReadExecutor({
    graph: 'graph', access: access(traversalGrant), cone: () => Promise.resolve(basisCone),
    captureTraversal: () => Promise.resolve(capture), retention, logger,
  });
  const observation = await executor.read({
    ...REQUEST, retention: 'coordinate', question: new TraversalQuestion(aperture, PageSize.of(1)),
  });
  expect(await observation.receipt).toMatchObject({ status: 'failed', cause: 'observation-failed' });
  expect(logger.errors).toEqual([{
    message: 'A receipt-only read encountered a defect',
    context: { error: defect, graph: 'graph', observer: 'person:reader', purpose: 'todos:display/v1', question: 'node.traverse/v1' },
  }]);
});
