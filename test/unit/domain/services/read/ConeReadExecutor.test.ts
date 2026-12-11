import ConeBasis from '../../../../../src/domain/services/cone/ConeBasis.ts';
import ObservationReceipts from '../../../../../src/domain/services/read/ObservationReceipts.ts';
import WitnessSequenceExecution from '../../../../../src/domain/services/read/WitnessSequenceExecution.ts';
import WarpReadRequest from '../../../../../src/domain/api/WarpReadRequest.ts';
import ConeAdmissionTally from '../../../../../src/domain/services/cone/ConeAdmissionTally.ts';
import EdgePropSet from '../../../../../src/domain/types/ops/EdgePropSet.ts';
import ConeStoreUnavailableError from '../../../../../src/domain/errors/ConeStoreUnavailableError.ts';
import type LoggerPort from '../../../../../src/ports/LoggerPort.ts';
import NoOpLogger from '../../../../../src/infrastructure/adapters/NoOpLogger.ts';
import type { OpticAnswer } from '../../../../../src/domain/api/OpticAnswer.ts';
import StructuralObserver from '../../../../../src/domain/api/StructuralObserver.ts';
import type { ReadingValue } from '../../../../../src/domain/api/ReadingValue.ts';
import WitnessSequenceQuestion from '../../../../../src/domain/api/WitnessSequenceQuestion.ts';
import Reading from '../../../../../src/domain/api/Reading.ts';
import WitnessPropertyQuestion from '../../../../../src/domain/api/WitnessPropertyQuestion.ts';
import { createManyObserver, createObserver } from '../../../../../src/domain/api/ObserverRuntime.ts';
import { assert, describe, expect, it, vi } from 'vitest';
import { nodeReadingOf } from '../../../../helpers/opticAnswers.ts';
import CancelledObservationReceipt from '../../../../../src/domain/api/CancelledObservationReceipt.ts';
import RefusedObservationReceipt from '../../../../../src/domain/api/RefusedObservationReceipt.ts';
import FailedObservationReceipt from '../../../../../src/domain/api/FailedObservationReceipt.ts';
import NodePropertyQuestion from '../../../../../src/domain/api/NodePropertyQuestion.ts';
import NodeQuestion from '../../../../../src/domain/api/NodeQuestion.ts';
import ObserverIdentity from '../../../../../src/domain/api/ObserverIdentity.ts';
import type OpticReading from '../../../../../src/domain/api/OpticReading.ts';
import Purpose from '../../../../../src/domain/api/Purpose.ts';
import ReadBudget from '../../../../../src/domain/api/ReadBudget.ts';
import WarpAccessDenied from '../../../../../src/domain/api/WarpAccessDenied.ts';
import WarpReadGrant from '../../../../../src/domain/api/WarpReadGrant.ts';
import { Dot } from '../../../../../src/domain/crdt/Dot.ts';
import ConeLaneBasis from '../../../../../src/domain/services/cone/ConeLaneBasis.ts';
import ConeReadExecutor from '../../../../../src/domain/services/read/ConeReadExecutor.ts';
import ImmutableBytes from '../../../../../src/domain/services/snapshot/ImmutableBytes.ts';
import EdgeAdd from '../../../../../src/domain/types/ops/EdgeAdd.ts';
import NodeRemove from '../../../../../src/domain/types/ops/NodeRemove.ts';
import NodeAdd from '../../../../../src/domain/types/ops/NodeAdd.ts';
import NodePropSet from '../../../../../src/domain/types/ops/NodePropSet.ts';
import WarpAccessPort from '../../../../../src/ports/WarpAccessPort.ts';
import InMemoryConeRecordStore from '../../../../helpers/InMemoryConeRecordStore.ts';
import MemoryConeFeed from '../../../../helpers/MemoryConeFeed.ts';

const LANE = 'main';

class StaticReadAccess extends WarpAccessPort {
  readonly #decision: WarpReadGrant | WarpAccessDenied;

  constructor(decision: WarpReadGrant | WarpAccessDenied) {
    super();
    this.#decision = decision;
  }

  override authorizeRead(): Promise<WarpReadGrant | WarpAccessDenied> {
    return Promise.resolve(this.#decision);
  }

  override authorizeWrite(): Promise<WarpAccessDenied> {
    return Promise.resolve(new WarpAccessDenied('read-only'));
  }
}

function createFixture(decision: WarpReadGrant | WarpAccessDenied, logger: LoggerPort = new NoOpLogger()) {
  const store = new InMemoryConeRecordStore();
  const feed = new MemoryConeFeed(LANE);
  const cone = ConeLaneBasis.ofLane({ store, feed, lane: LANE });
  const access = new StaticReadAccess(decision);
  const executor = new ConeReadExecutor({ graph: 'graph-1', access, logger, cone: async () => await Promise.resolve(cone) });
  return { store, feed, cone, access, executor };
}

describe('ConeReadExecutor', () => {
  const observer = ObserverIdentity.of('audit', 'agent-1');
  const purpose = Purpose.of('audit', 'investigation', 1);
  const defaultBudget = ReadBudget.of({ records: 5, bytes: 4096, work: 10 });
  const grant = new WarpReadGrant({ authority: 'auth-1', budget: defaultBudget });

  it.each(['sequence', 'fold'])('settles a %s pin failure before a callback can observe values', async kind => {
    const { feed, executor, store } = createFixture(grant);
    feed.append('alice', [new NodeAdd('task:a', new Dot('alice', 1)), new NodePropSet('task:a', 'title', 'present')]);
    const decode = vi.fn(() => 1);
    const declaration = { id: 'tasks.pin', version: 1, purpose };
    const question = kind === 'sequence'
      ? new WitnessSequenceQuestion(createManyObserver(declaration, () => [Reading.property({ subject: 'task:a', key: 'title' })], decode))
      : StructuralObserver.fold({ ...declaration, match: '*', distinctions: [], initial: () => 0, update: decode, emit: n => n });
    vi.spyOn(store, 'pinReadRoot').mockRejectedValueOnce(new ConeStoreUnavailableError('pin', new Error('unavailable')));
    const result = await executor.read({ observer, purpose, question, budget: null });
    expect(await Array.fromAsync(result)).toEqual([]);
    expect(await result.receipt).toMatchObject({ status: 'failed', records: 0, cause: 'E_CONE_STORE_UNAVAILABLE' });
    expect(decode).not.toHaveBeenCalled();
    const recovered = await executor.read({ observer, purpose, question, budget: null });
    expect(await Array.fromAsync(recovered)).toHaveLength(1);
    expect(decode).toHaveBeenCalledOnce();
  });

  it.each(['record', 'endpoint'])('stops a fold cancelled while awaiting the next %s', async stage => {
    const { feed, executor, store } = createFixture(grant);
    feed.append('alice', [
      new NodeAdd('task', new Dot('alice', 1)),
      new EdgeAdd({ from: 'task', to: 'task', label: 'loop', dot: new Dot('alice', 2) }),
    ]);
    const question = StructuralObserver.fold({
      id: 'tasks.count', version: 1, purpose, match: '*', distinctions: [],
      initial: () => 0, update: (count: number) => count + 1, emit: count => count,
    });
    const result = await executor.read({ observer, purpose, budget: null, question });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const iterator = result[Symbol.asyncIterator]();
    if (stage === 'record') {
      const walk = store.walkFamily.bind(store);
      vi.spyOn(store, 'walkFamily').mockImplementationOnce((root, family, charge) => {
        const stream = walk(root, family, charge);
        const next = stream.next.bind(stream);
        vi.spyOn(stream, 'next').mockImplementationOnce(async () => {
          const record = await next();
          entered.resolve();
          await release.promise;
          return record;
        });
        return stream;
      });
    } else {
      expect(await iterator.next()).toMatchObject({ value: { value: 1 } });
      const read = store.readRecords.bind(store);
      vi.spyOn(store, 'readRecords').mockImplementationOnce(async (root, keys) => {
        entered.resolve();
        await release.promise;
        return await read(root, keys);
      });
    }
    const pending = iterator.next();
    await entered.promise;
    const cancelled = result.cancel();
    release.resolve();
    expect(await pending).toMatchObject({ done: true });
    expect(await cancelled).toMatchObject({ status: 'cancelled', records: stage === 'record' ? 1 : 3 });
  });

  it.each([1, 2])('stops at the fold family or endpoint admission barrier with %i work units', async limit => {
    const budget = ReadBudget.of({ records: limit, work: limit, bytes: 4096 });
    const { executor, feed } = createFixture(new WarpReadGrant({ authority: 'reader', budget }));
    feed.append('alice', [
      new NodeAdd('task', new Dot('alice', 1)),
      new EdgeAdd({ from: 'task', to: 'task', label: 'loop', dot: new Dot('alice', 2) }),
    ]);
    const question = StructuralObserver.fold({
      id: 'tasks.count', version: 1, purpose, match: '*', distinctions: [],
      initial: () => 0, update: (count: number) => count + 1, emit: n => n,
    });
    const result = await executor.read({ observer, purpose, question, budget });
    expect(await Array.fromAsync(result)).toMatchObject([{ value: 1 }]);
    expect(await result.receipt).toMatchObject({ status: 'budget-exhausted', records: limit });
  });

  it('withholds a non-witness record returned by a family storage implementation', async () => {
    const { executor, store } = createFixture(grant);
    const update = vi.fn((count: number) => count + 1);
    const question = StructuralObserver.fold({
      id: 'tasks.count', version: 1, purpose, match: '*', distinctions: [], initial: () => 0, update, emit: n => n,
    });
    const result = await executor.read({ observer, purpose, question, budget: null });
    const tally = ConeAdmissionTally.empty('alice');
    const walk = store.walkFamily.bind(store);
    vi.spyOn(store, 'walkFamily').mockImplementationOnce((root, family, charge) => {
      const stream = walk(root, family, charge);
      vi.spyOn(stream, 'next').mockResolvedValueOnce({ done: false, value: tally });
      return stream;
    });
    expect(await Array.fromAsync(result)).toEqual([]);
    expect(await result.receipt).toMatchObject({ status: 'completed', records: 0 });
    expect(update).not.toHaveBeenCalled();
  });

  it.each(['target', 'decode', 'delivery'])('closes a sequence as cancellation arrives at %s', async stage => {
    const { cone, feed } = createFixture(grant);
    feed.append('alice', [new NodeAdd('item', new Dot('alice', 1)), new NodePropSet('item', 'title', 'first')]);
    const basis = await cone.advance();
    assert(basis instanceof ConeBasis);
    let stopped = false;
    const targets = () => {
      stopped = stage === 'target';
      return [Reading.property({ subject: 'item', key: 'title' })];
    };
    const decode = () => { stopped = stage === 'decode'; return 'value'; };
    const question = new WitnessSequenceQuestion(createManyObserver({ id: 'tasks.values', version: 1, purpose }, targets, decode));
    const request = new WarpReadRequest({ observer, purpose, budget: null, graph: 'graph', question: question.name, witnessScope: 'sequence', subject: null, key: null });
    const execution = new WitnessSequenceExecution({ request, receipt: new ObservationReceipts(request), question, cone, basis, grant,
      reportDefect: vi.fn(), authorize: () => Promise.resolve(grant) });
    const iterator = execution.readings(() => stopped);
    if (stage === 'delivery') {
      expect(await iterator.next()).toMatchObject({ done: false, value: { value: 'value' } });
      stopped = true;
    }
    expect(await iterator.next()).toMatchObject({ done: true, value: { status: 'cancelled', records: stage === 'target' ? 0 : 1 } });
  });

  it('ends an unsupported sequence target before requesting its record', async () => {
    const { executor, store } = createFixture(grant);
    const question = new WitnessSequenceQuestion(createManyObserver({ id: 'tasks.values', version: 1, purpose },
      () => [Reading.nodeExists({ subject: 'task' })], () => null));
    const result = await executor.read({ observer, purpose, question, budget: null });
    const records = vi.spyOn(store, 'readRecords');
    expect(await Array.fromAsync(result)).toEqual([]);
    expect(await result.receipt).toMatchObject({ status: 'failed', cause: 'unsupported-witness-target', records: 0 });
    expect(records).not.toHaveBeenCalled();
  });

  it('folds only matching traces from a mixed in-memory graph', async () => {
    const ample = new WarpReadGrant({ authority: 'graph', budget: ReadBudget.of({ records: 64, bytes: 8192, work: 64 }) });
    const { feed, executor } = createFixture(ample);
    feed.append('alice', [
      new NodeAdd('task:a', new Dot('alice', 1)),
      new NodeAdd('other', new Dot('alice', 2)),
      new NodeAdd('task:deleted', new Dot('alice', 3)),
      new NodeRemove('task:deleted', [Dot.encode(new Dot('alice', 3))]),
    ]);
    const question = StructuralObserver.fold({
      id: 'tasks.count', version: 1, purpose, match: 'task:*', expose: [], distinctions: [],
      initial: () => 0, update: (count: number) => count + 1, emit: count => count,
    });
    const result = await executor.read({ observer, purpose, budget: null, question });
    const answers: OpticAnswer[] = [];
    for await (const answer of result) { answers.push(answer); }
    expect(answers).toMatchObject([{ value: 1 }]);
    expect(await result.receipt).toMatchObject({ status: 'completed' });
  });

  it('emits only edges with two matching visible endpoints', async () => {
    const ample = new WarpReadGrant({ authority: 'graph', budget: ReadBudget.of({ records: 128, bytes: 8192, work: 128 }) });
    const { executor, feed } = createFixture(ample);
    feed.append('alice', [
      new NodeAdd('task:a', new Dot('alice', 1)),
      new NodeAdd('task:b', new Dot('alice', 2)),
      new EdgeAdd({ from: 'task:a', to: 'task:b', label: 'visible', dot: new Dot('alice', 3) }),
      new EdgePropSet({ from: 'task:a', to: 'task:b', label: 'visible', key: 'color', value: 'blue' }),
      new EdgeAdd({ from: 'task:a', to: 'task:missing', label: 'dangling', dot: new Dot('alice', 4) }),
      new EdgeAdd({ from: 'task:a', to: 'private', label: 'outside', dot: new Dot('alice', 5) }),
    ]);
    const question = StructuralObserver.fold({
      id: 'tasks.edges', version: 1, purpose, match: 'task:*', expose: [], distinctions: [],
      initial: () => '', update: (_previous: string, trace) => trace.kind === 'edge' ? trace.label : trace.subject,
      emit: value => value,
    });
    const result = await executor.read({ observer, purpose, question, budget: null });
    const answers: OpticAnswer[] = [];
    for await (const answer of result) { answers.push(answer); }
    expect(answers).toHaveLength(3);
    expect(answers).toEqual(expect.arrayContaining([
      expect.objectContaining({ value: 'task:a' }), expect.objectContaining({ value: 'task:b' }),
    ]));
    expect(answers[2]).toMatchObject({ value: 'visible' });
    expect(await result.receipt).toMatchObject({ status: 'completed' });
  });

  it.each([
    { bytes: 1, updates: 0 },
    { bytes: 512, updates: 1 },
  ])('charges the projected input before the fold and the answer before delivery at $bytes bytes', async ({ bytes, updates }) => {
    const allowed = new WarpReadGrant({ authority: 'graph', budget: ReadBudget.of({ records: 32, bytes, work: 32 }) });
    const { executor, feed } = createFixture(allowed);
    feed.append('alice', [new NodeAdd('task:a', new Dot('alice', 1))]);
    const update = vi.fn((count: number) => count + 1);
    const question = StructuralObserver.fold({
      id: 'tasks.digest', version: 1, purpose, match: 'task:*', distinctions: [], expose: [],
      initial: () => 0, update, emit: () => 'x'.repeat(1024),
    });
    const result = await executor.read({ observer, purpose, question, budget: null });
    expect(await result[Symbol.asyncIterator]().next()).toMatchObject({ done: true });
    expect(update).toHaveBeenCalledTimes(updates);
    expect(await result.receipt).toMatchObject({ status: 'budget-exhausted', bytes: 0 });
  });

  it.each(['sequence', 'fold'])('settles a %s storage failure as a typed receipt before delivery', async kind => {
    const { executor, feed, store } = createFixture(grant);
    feed.append('alice', [new NodeAdd('task:a', new Dot('alice', 1))]);
    const declaration = { id: 'items.title', purpose, version: 1 };
    const question = kind === 'sequence'
      ? new WitnessSequenceQuestion(createManyObserver(declaration, () => [Reading.property({ subject: 'task:a', key: 'title' })], () => null))
      : StructuralObserver.fold({ ...declaration, match: '*', distinctions: [], initial: () => 0, update: (n: number) => n + 1, emit: n => n });
    const result = await executor.read({ observer, purpose, question, budget: null });
    const fault = new ConeStoreUnavailableError('read', new Error('offline'));
    if (kind === 'sequence') {
      vi.spyOn(store, 'readRecords').mockRejectedValueOnce(fault);
    } else {
      const walk = store.walkFamily.bind(store);
      vi.spyOn(store, 'walkFamily').mockImplementationOnce((root, family, charge) => {
        const stream = walk(root, family, charge);
        vi.spyOn(stream, 'next').mockRejectedValueOnce(fault);
        return stream;
      });
    }
    expect(await result[Symbol.asyncIterator]().next()).toMatchObject({ done: true });
    expect(await result.receipt).toMatchObject({ status: 'failed', cause: 'E_CONE_STORE_UNAVAILABLE', records: 0, bytes: 0 });
  });

  it('keeps the node answer and its charges when a folded edge endpoint lookup fails', async () => {
    const { executor, feed, store } = createFixture(grant);
    feed.append('alice', [
      new NodeAdd('task', new Dot('alice', 1)),
      new EdgeAdd({ from: 'task', to: 'task', label: 'loop', dot: new Dot('alice', 2) }),
    ]);
    const question = StructuralObserver.fold({
      id: 'tasks.tally', purpose, version: 1, match: '*', distinctions: [],
      initial: () => 0, update: (count: number) => count + 1, emit: n => n,
    });
    const result = await executor.read({ observer, purpose, question, budget: null });
    const iterator = result[Symbol.asyncIterator]();
    expect(await iterator.next()).toMatchObject({ value: { value: 1 } });
    vi.spyOn(store, 'readRecords').mockRejectedValueOnce(new ConeStoreUnavailableError('read endpoints', new Error('offline')));
    expect(await iterator.next()).toMatchObject({ done: true });
    expect(await result.receipt).toMatchObject({ status: 'failed', cause: 'E_CONE_STORE_UNAVAILABLE', records: 3, bytes: 1 });
  });

  it.each(['sequence', 'fold'])('reports a %s callback defect on receipt demand', async kind => {
    const logger = new NoOpLogger();
    const reported = vi.spyOn(logger, 'error');
    const { executor, feed } = createFixture(grant, logger);
    feed.append('alice', [new NodeAdd('task:a', new Dot('alice', 1)), new NodePropSet('task:a', 'title', 'present')]);
    const declaration = { id: 'items.title', purpose, version: 1 };
    const defect = new ConeStoreUnavailableError('user callback', new Error('private detail'));
    function broken(): never { throw defect; }
    const question = kind === 'sequence'
      ? new WitnessSequenceQuestion(createManyObserver(declaration, () => [Reading.property({ subject: 'task:a', key: 'title' })], broken))
      : StructuralObserver.fold({ ...declaration, match: '*', distinctions: [], initial: () => 0, update: broken, emit: n => n });
    const result = await executor.read({ observer, purpose, question, budget: null });
    expect(await result.receipt).toMatchObject({ status: 'failed', cause: 'observation-failed' });
    expect(reported).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ error: defect, question: 'items.title/v1' }));
  });

  it('decodes property targets in declaration order against one captured basis', async () => {
    const { feed, executor } = createFixture(grant);
    feed.append('alice', [new NodeAdd('item', new Dot('alice', 1)), new NodePropSet('item', 'title', 'first')]);
    feed.append('alice', [new NodePropSet('item', 'optional', null)]);
    const sequence = createManyObserver({ id: 'items.titles', purpose, version: 1 }, () => [
      Reading.property({ subject: 'item', key: 'title' }), Reading.property({ subject: 'missing', key: 'title' }),
      Reading.property({ subject: 'item', key: 'optional' }),
    ], value => typeof value === 'string' ? value.toUpperCase() : 'present null');
    const result = await executor.read({ observer, purpose, budget: null, question: new WitnessSequenceQuestion(sequence) });
    const answers: OpticAnswer[] = [];
    for await (const answer of result) { answers.push(answer); }
    expect(answers).toMatchObject([{ value: 'FIRST', present: true }, { value: null, present: false }, { value: 'present null', present: true }]);
    expect(await result.receipt).toMatchObject({ status: 'completed', records: 3 });
  });

  it('starts no record read when cancellation wins during sequence target authorization', async () => {
    const { access, executor, store } = createFixture(grant);
    const entered = Promise.withResolvers<void>();
    const permission = Promise.withResolvers<WarpReadGrant>();
    const port: WarpAccessPort = access;
    vi.spyOn(port, 'authorizeRead').mockImplementation(request => {
      if (request.subject === null) { return Promise.resolve(grant); }
      entered.resolve();
      return permission.promise;
    });
    const noValue = vi.fn<() => null>().mockReturnValue(null);
    const sequence = createManyObserver({ id: 'items.titles', purpose, version: 1 }, () => [
      Reading.property({ subject: 'item', key: 'title' }),
    ], noValue);
    const result = await executor.read({ observer, purpose, budget: null, question: new WitnessSequenceQuestion(sequence) });
    const next = result[Symbol.asyncIterator]().next();
    await entered.promise;
    const reads = vi.spyOn(store, 'readRecords');
    const cancelled = result.cancel();
    permission.resolve(grant);
    expect(await next).toMatchObject({ done: true });
    expect(reads).not.toHaveBeenCalled();
    expect(noValue).not.toHaveBeenCalled();
    expect(await cancelled).toMatchObject({ status: 'cancelled', records: 0, bytes: 0 });
  });

  it.each(['property', 'sequence'])('skips the %s decoder when cancellation wins during its record read', async kind => {
    const { executor, feed, store } = createFixture(grant);
    feed.append('alice', [new NodeAdd('item', new Dot('alice', 1)), new NodePropSet('item', 'title', 'secret')]);
    const declaration = { id: 'items.title', version: 1, purpose };
    const target = Reading.property({ subject: 'item', key: 'title' });
    const decode = vi.fn(() => null);
    const question = kind === 'property'
      ? new WitnessPropertyQuestion(createObserver(declaration, target, decode))
      : new WitnessSequenceQuestion(createManyObserver(declaration, () => [target], decode));
    const result = await executor.read({ observer, purpose, question, budget: null });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const readRecords = store.readRecords.bind(store);
    vi.spyOn(store, 'readRecords').mockImplementation(async (root, keys) => {
      entered.resolve();
      await release.promise;
      return await readRecords(root, keys);
    });
    const next = result[Symbol.asyncIterator]().next();
    await entered.promise;
    const cancelled = result.cancel();
    release.resolve();
    expect(await next).toMatchObject({ done: true });
    expect(decode).not.toHaveBeenCalled();
    expect(await cancelled).toMatchObject({ status: 'cancelled', records: 1, bytes: 0 });
  });

  it('keeps the first answer when the next sequence target is denied', async () => {
    const { access, executor, feed } = createFixture(grant);
    feed.append('alice', [new NodeAdd('allowed', new Dot('alice', 1)), new NodePropSet('allowed', 'title', 'first')]);
    const port: WarpAccessPort = access;
    const requests = vi.spyOn(port, 'authorizeRead').mockImplementation(request =>
      Promise.resolve(request.subject === 'denied' ? new WarpAccessDenied('private') : grant));
    const decode = vi.fn((value: ReadingValue) => value === 'first');
    const sequence = createManyObserver({ id: 'items.titles', purpose, version: 1 }, () =>
      ['allowed', 'denied', 'unreached'].map(subject => Reading.property({ subject, key: 'title' })), decode);
    const result = await executor.read({ observer, purpose, budget: null, question: new WitnessSequenceQuestion(sequence) });
    const answers: OpticAnswer[] = [];
    for await (const answer of result) { answers.push(answer); }
    expect(answers).toMatchObject([{ subject: 'allowed', value: true }]);
    expect(decode).toHaveBeenCalledTimes(1);
    expect(requests.mock.calls.map(([request]) => request.subject)).toEqual([null, 'allowed', 'denied']);
    expect(await result.receipt).toMatchObject({ status: 'failed', cause: 'witness-target-refused', records: 1 });
  });

  it.each([
    { bytes: 2, expectedDecodes: 0 },
    { bytes: 8, expectedDecodes: 1 },
  ])('accounts for sequence trace and projection bytes with a $bytes byte grant', async ({ bytes, expectedDecodes }) => {
    const budget = ReadBudget.of({ records: 2, bytes, work: 2 });
    const { feed, executor } = createFixture(new WarpReadGrant({ authority: 'reader', budget }));
    feed.append('alice', [new NodeAdd('item', new Dot('alice', 1)), new NodePropSet('item', 'title', 'short')]);
    const decode = vi.fn(() => 'projected title');
    const sequence = createManyObserver({ id: 'items.titles', purpose, version: 1 }, () => [
      Reading.property({ subject: 'item', key: 'title' }),
    ], decode);
    const result = await executor.read({ observer, purpose, budget, question: new WitnessSequenceQuestion(sequence) });
    const answers: OpticAnswer[] = [];
    for await (const answer of result) { answers.push(answer); }
    expect(answers).toEqual([]);
    expect(decode).toHaveBeenCalledTimes(expectedDecodes);
    expect(await result.receipt).toMatchObject({ status: 'budget-exhausted', records: 1, bytes: 0 });
  });

  it.each([
    { bytes: 64, status: 'completed', calls: 1 },
    { bytes: 2, status: 'budget-exhausted', calls: 0 },
    { bytes: 8, status: 'budget-exhausted', calls: 1 },
  ])('checks both trace and projected bytes for a property witness with $bytes bytes', async ({ bytes, status, calls }) => {
    const budget = ReadBudget.of({ records: 1, bytes, work: 1 });
    const { feed, executor } = createFixture(new WarpReadGrant({ authority: 'reader', budget }));
    feed.append('alice', [new NodeAdd('item', new Dot('alice', 1)), new NodePropSet('item', 'title', 'short')]);
    const decode = vi.fn(() => 'projected title');
    const plan = createObserver({ id: 'items.title', purpose, version: 1 }, Reading.property({ subject: 'item', key: 'title' }), decode);
    const result = await executor.read({ observer, purpose, budget, question: new WitnessPropertyQuestion(plan) });
    const answers: OpticAnswer[] = [];
    for await (const answer of result) { answers.push(answer); }
    expect(await result.receipt).toMatchObject({ status, records: 1 });
    expect(decode).toHaveBeenCalledTimes(calls);
    expect(answers).toMatchObject(status === 'completed' ? [{ value: 'projected title', subject: 'item', key: 'title' }] : []);
  });

  it('reports refused when access is denied by WarpAccessDenied', async () => {
    const { executor } = createFixture(new WarpAccessDenied('unauthorized'));

    const observation = await executor.read({
      observer,
      purpose,
      budget: null,
      question: new NodeQuestion('item-1'),
    });

    const receipt = await observation.receipt;
    expect(receipt.status).toBe('refused');
    expect(receipt.cause).toBe('access-denied: unauthorized');
    expect(receipt).toBeInstanceOf(RefusedObservationReceipt);
    expect(receipt.records).toBe(0);
  });

  it('reports refused when access boundary returns a non-grant value at runtime', async () => {
    const malformedAccess = new (class extends WarpAccessPort {
      override authorizeRead(): Promise<WarpReadGrant> {
        // @ts-expect-error Exercising runtime defense when a JS caller returns a non-grant object
        return Promise.resolve({ notAGrant: true });
      }

      override authorizeWrite(): Promise<WarpAccessDenied> {
        return Promise.resolve(new WarpAccessDenied('read-only'));
      }
    })();
    const store = new InMemoryConeRecordStore();
    const feed = new MemoryConeFeed(LANE);
    const cone = ConeLaneBasis.ofLane({ store, feed, lane: LANE });
    const executor = new ConeReadExecutor({ graph: 'graph-1', access: malformedAccess, cone: async () => await Promise.resolve(cone) });

    const observation = await executor.read({
      observer,
      purpose,
      budget: null,
      question: new NodeQuestion('item-1'),
    });

    const receipt = await observation.receipt;
    expect(receipt.status).toBe('refused');
    expect(receipt.cause).toBe('access-denied: the access boundary gave no grant');
  });

  it('reports a failed read without prescribing storage repairs when writer history diverges', async () => {
    const { feed, executor } = createFixture(grant);
    feed.append('alice', [new NodeAdd('item-1', new Dot('alice', 1))]);
    feed.diverged.add('alice');

    const observation = await executor.read({
      observer,
      purpose,
      budget: null,
      question: new NodeQuestion('item-1'),
    });

    const receipt = await observation.receipt;
    expect(receipt).toBeInstanceOf(FailedObservationReceipt);
    expect(receipt.cause).toBe('cone_writer_diverged');
    expect(receipt instanceof FailedObservationReceipt && receipt.repairHints).toEqual([]);
  });

  it('offers a read retry when concurrent changes exhaust the publication attempts', async () => {
    const { store, feed, executor } = createFixture(grant);
    feed.append('alice', [new NodeAdd('item-1', new Dot('alice', 1))]);
    store.beforePublish = head => {
      store.forceHead(head);
      return Promise.resolve();
    };

    const observation = await executor.read({ observer, purpose, budget: null, question: new NodeQuestion('item-1') });
    const receipt = await observation.receipt;
    expect(receipt.cause).toBe('cone_contended');
    expect(receipt instanceof FailedObservationReceipt && receipt.repairHints).toEqual([
      { code: 'retry_read', message: 'Concurrent changes interrupted the read. Retry the read.' },
    ]);
  });

  it('answers node presence question for an alive node and dead node', async () => {
    const { feed, executor } = createFixture(grant);
    feed.append('alice', [new NodeAdd('item-1', new Dot('alice', 1))]);

    const liveObs = await executor.read({
      observer,
      purpose,
      budget: null,
      question: new NodeQuestion('item-1'),
    });
    const liveReadings: OpticReading[] = [];
    for await (const r of liveObs) {
      liveReadings.push(nodeReadingOf(r));
    }
    expect(liveReadings).toHaveLength(1);
    expect(liveReadings[0]?.present).toBe(true);
    expect(liveReadings[0]?.value).toBeNull();
    const liveReceipt = await liveObs.receipt;
    expect(liveReceipt.status).toBe('completed');
    expect(liveReceipt.question).toBe('node.presence/v1');
    expect(liveReceipt.records).toBe(1);

    const deadObs = await executor.read({
      observer,
      purpose,
      budget: null,
      question: new NodeQuestion('missing-node'),
    });
    const deadReadings: OpticReading[] = [];
    for await (const r of deadObs) {
      deadReadings.push(nodeReadingOf(r));
    }
    expect(deadReadings).toHaveLength(1);
    expect(deadReadings[0]?.present).toBe(false);
    expect(deadReadings[0]?.value).toBeNull();
  });

  it('answers property presence question for alive node and dead node', async () => {
    const { feed, executor } = createFixture(grant);
    feed.append('alice', [
      new NodeAdd('item-1', new Dot('alice', 1)),
      new NodePropSet('item-1', 'color', 'green'),
    ]);

    const propObs = await executor.read({
      observer,
      purpose,
      budget: null,
      question: new NodePropertyQuestion('item-1', 'color'),
    });
    const readings: OpticReading[] = [];
    for await (const r of propObs) {
      readings.push(nodeReadingOf(r));
    }
    expect(readings[0]?.present).toBe(true);
    expect(readings[0]?.value).toBe('green');

    const missingPropObs = await executor.read({
      observer,
      purpose,
      budget: null,
      question: new NodePropertyQuestion('item-1', 'nonexistent'),
    });
    const missingReadings: OpticReading[] = [];
    for await (const r of missingPropObs) {
      missingReadings.push(nodeReadingOf(r));
    }
    expect(missingReadings[0]?.present).toBe(false);
    expect(missingReadings[0]?.value).toBeNull();

    const deadPropObs = await executor.read({
      observer,
      purpose,
      budget: null,
      question: new NodePropertyQuestion('missing-node', 'color'),
    });
    const deadReadings: OpticReading[] = [];
    for await (const r of deadPropObs) {
      deadReadings.push(nodeReadingOf(r));
    }
    expect(deadReadings[0]?.present).toBe(false);
    expect(deadReadings[0]?.value).toBeNull();
  });

  it('reports budget-exhausted when encoded byte size exceeds budget.bytes', async () => {
    const tinyBudget = ReadBudget.of({ records: 5, bytes: 2, work: 10 });
    const tinyGrant = new WarpReadGrant({ authority: 'auth-1', budget: tinyBudget });
    const { feed, executor } = createFixture(tinyGrant);
    feed.append('alice', [
      new NodeAdd('item-1', new Dot('alice', 1)),
      new NodePropSet('item-1', 'title', 'very large text that exceeds byte limit'),
    ]);

    const observation = await executor.read({
      observer,
      purpose,
      budget: null,
      question: new NodePropertyQuestion('item-1', 'title'),
    });

    const readings: OpticReading[] = [];
    for await (const r of observation) {
      readings.push(nodeReadingOf(r));
    }
    expect(readings).toHaveLength(0);
    const receipt = await observation.receipt;
    expect(receipt.status).toBe('budget-exhausted');
    expect(receipt.records).toBe(1);
  });

  it('emits a reading whose encoded size equals the byte budget, and refuses one a byte over it', async () => {
    // Oracle: a string property is charged its canonical JSON text, so 'abc' costs the 5 bytes of "abc".
    const fixture = (bytes: number) => {
      const fixed = createFixture(new WarpReadGrant({ authority: 'auth-1', budget: ReadBudget.of({ records: 1, bytes, work: 1 }) }));
      fixed.feed.append('alice', [new NodeAdd('item-1', new Dot('alice', 1)), new NodePropSet('item-1', 'title', 'abc')]);
      return fixed.executor;
    };
    const question = new NodePropertyQuestion('item-1', 'title');

    const exact = await fixture(5).read({ observer, purpose, budget: null, question });
    const exactReadings: OpticReading[] = [];
    for await (const r of exact) {
      exactReadings.push(nodeReadingOf(r));
    }
    const over = await fixture(4).read({ observer, purpose, budget: null, question });

    expect(exactReadings).toEqual([expect.objectContaining({ value: 'abc', present: true })]);
    expect(await exact.receipt).toMatchObject({ status: 'completed', records: 1 });
    expect(await over.receipt).toMatchObject({ status: 'budget-exhausted', records: 1 });
  });

  it('reports on the completed receipt the bytes the reading was charged (F-1)', async () => {
    // Oracle: 'green' is charged the 7 bytes of its canonical JSON text "green".
    const { feed, executor } = createFixture(grant);
    feed.append('alice', [new NodeAdd('item-1', new Dot('alice', 1)), new NodePropSet('item-1', 'color', 'green')]);

    const property = await executor.read({ observer, purpose, budget: null, question: new NodePropertyQuestion('item-1', 'color') });
    for await (const r of property) {
      expect(nodeReadingOf(r).value).toBe('green');
    }
    const node = await executor.read({ observer, purpose, budget: null, question: new NodeQuestion('item-1') });

    expect(await property.receipt).toMatchObject({ status: 'completed', records: 1, bytes: 7, aggregate: { pages: 1, records: 1, bytes: 7 } });
    expect(await node.receipt).toMatchObject({ status: 'completed', records: 1, bytes: 0, aggregate: { pages: 1, records: 1, bytes: 0 } });
  });

  it('reports the charged bytes when iteration stops after the reading was emitted (F-1)', async () => {
    const { feed, executor } = createFixture(grant);
    feed.append('alice', [new NodeAdd('item-1', new Dot('alice', 1)), new NodePropSet('item-1', 'color', 'green')]);

    const observation = await executor.read({ observer, purpose, budget: null, question: new NodePropertyQuestion('item-1', 'color') });
    for await (const r of observation) {
      expect(nodeReadingOf(r).value).toBe('green');
      break;
    }

    const receipt = await observation.receipt;
    expect(receipt).toBeInstanceOf(CancelledObservationReceipt);
    expect(receipt).toMatchObject({ records: 1, bytes: 7, aggregate: { pages: 1, records: 1, bytes: 7 } });
  });

  it('reports cancelled when cancel() is called on an active observation', async () => {
    const { executor } = createFixture(grant);

    const observation = await executor.read({
      observer,
      purpose,
      budget: null,
      question: new NodeQuestion('item-1'),
    });

    const receipt = await observation.cancel();
    expect(receipt.status).toBe('cancelled');
    expect(receipt.cause).toBe('cancelled');
    expect(receipt).toBeInstanceOf(CancelledObservationReceipt);
  });

  it('ended observation preserves terminal status even if cancel() is called before draining', async () => {
    const { executor } = createFixture(new WarpAccessDenied('denied'));

    const observation = await executor.read({
      observer,
      purpose,
      budget: null,
      question: new NodeQuestion('item-1'),
    });

    const cancelReceipt = await observation.cancel();
    expect(cancelReceipt.status).toBe('refused');
    const receipt = await observation.receipt;
    expect(receipt.status).toBe('refused');
  });

  it('does not leak Object.prototype properties and preserves explicit null property values', async () => {
    const { feed, executor } = createFixture(grant);
    feed.append('alice', [
      new NodeAdd('item-1', new Dot('alice', 1)),
      new NodePropSet('item-1', 'nullable', null),
    ]);

    for (const protoKey of ['__proto__', 'toString', 'constructor', 'valueOf']) {
      const protoObs = await executor.read({
        observer,
        purpose,
        budget: null,
        question: new NodePropertyQuestion('item-1', protoKey),
      });
      const protoReadings: OpticReading[] = [];
      for await (const r of protoObs) {
        protoReadings.push(nodeReadingOf(r));
      }
      expect(protoReadings[0]?.present).toBe(false);
      expect(protoReadings[0]?.value).toBeNull();
    }

    const nullPropObs = await executor.read({
      observer,
      purpose,
      budget: null,
      question: new NodePropertyQuestion('item-1', 'nullable'),
    });
    const nullReadings: OpticReading[] = [];
    for await (const r of nullPropObs) {
      nullReadings.push(nodeReadingOf(r));
    }
    expect(nullReadings[0]?.present).toBe(true);
    expect(nullReadings[0]?.value).toBeNull();
  });

  it('reads a stored property named __proto__ as present, with its value', async () => {
    const { feed, executor } = createFixture(grant);
    feed.append('alice', [new NodeAdd('item-1', new Dot('alice', 1)), new NodePropSet('item-1', '__proto__', 'stored')]);

    const observation = await executor.read({ observer, purpose, budget: null, question: new NodePropertyQuestion('item-1', '__proto__') });
    const readings: OpticReading[] = [];
    for await (const r of observation) {
      readings.push(nodeReadingOf(r));
    }

    expect(readings).toEqual([expect.objectContaining({ subject: 'item-1', key: '__proto__', present: true, value: 'stored' })]);
  });

  it('charges actual byte length for ImmutableBytes, arrays, and objects, and 0 bytes for node presence or absent properties', async () => {
    const smallBudget = ReadBudget.of({ records: 1, bytes: 16, work: 1 });
    const smallGrant = new WarpReadGrant({ authority: 'auth-1', budget: smallBudget });
    const { feed, cone, executor } = createFixture(smallGrant);
    feed.append('alice', [
      new NodeAdd('item-1', new Dot('alice', 1)),
      new NodePropSet('item-1', 'blob', new Uint8Array(64)),
      new NodePropSet('item-1', 'nested', { items: ['a', 'b'], emptyArr: [], emptyObj: {} }),
    ]);

    const blobObs = await executor.read({
      observer,
      purpose,
      budget: null,
      question: new NodePropertyQuestion('item-1', 'blob'),
    });
    const blobReceipt = await blobObs.receipt;
    expect(blobReceipt.status).toBe('budget-exhausted');

    const nestedAccess = new StaticReadAccess(new WarpReadGrant({ authority: 'auth-1', budget: ReadBudget.of({ records: 1, bytes: 1024, work: 1 }) }));
    const nestedExecutor = new ConeReadExecutor({ graph: 'graph-1', access: nestedAccess, cone: async () => await Promise.resolve(cone) });
    const nestedObs = await nestedExecutor.read({
      observer,
      purpose,
      budget: null,
      question: new NodePropertyQuestion('item-1', 'nested'),
    });
    expect((await nestedObs.receipt).status).toBe('completed');

    const oneByteBudget = ReadBudget.of({ records: 1, bytes: 1, work: 1 });
    const oneByteAccess = new StaticReadAccess(new WarpReadGrant({ authority: 'auth-1', budget: oneByteBudget }));
    const oneByteExecutor = new ConeReadExecutor({ graph: 'graph-1', access: oneByteAccess, cone: async () => await Promise.resolve(cone) });
    const presenceObs = await oneByteExecutor.read({
      observer,
      purpose,
      budget: null,
      question: new NodeQuestion('item-1'),
    });
    expect((await presenceObs.receipt).status).toBe('completed');
  });
});
