import { afterEach, expect, it, vi } from 'vitest';
import { StructuralObserver, ObserverIdentity, Optic, Purpose, ReadBudget, WarpAccessDenied, type WitnessTrace } from '../../../index.ts';
import ConeReader from '../../../src/domain/services/cone/ConeReader.ts';
import { intent } from '../../../advanced.ts';
import { disposeWarpFixtures, open, repository, retained, TestAccess } from '../../helpers/WarpWriteFixture.ts';

afterEach(disposeWarpFixtures);

it('folds node and edge traces as pulled and stops before exceeding the read budget', async () => {
  const access = new TestAccess();
  const authorize = vi.spyOn(access, 'authorizeRead');
  const warp = await open(await repository(), {}, access);
  const subjects = ['task:a', 'task:b', 'task:c', 'task:d', 'private'];
  retained(await warp.as('alice').execute([
    ...subjects.map(subject => intent.node.add({ subject })),
    intent.edge.add({ from: 'task:a', to: 'task:b', label: 'link' }),
    intent.edge.add({ from: 'task:a', to: 'private', label: 'hidden' }),
  ]));
  const step = vi.fn((count: number) => count + 1);
  const observer = StructuralObserver.fold({
    id: 'tasks.count', version: 1, purpose: Purpose.of('tasks', 'count', 1),
    match: 'task:*', expose: [], distinctions: [],
    initial: () => 0, update: step, emit: count => count,
  });
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader'))).witness(observer);
  const observation = await query.read();
  expect(authorize).toHaveBeenCalledWith(expect.objectContaining({
    witnessScope: 'fold', projection: expect.objectContaining({ match: 'task:*', expose: [] }),
  }));
  const iterator = observation[Symbol.asyncIterator]();
  expect(step).not.toHaveBeenCalled();
  expect(await iterator.next()).toMatchObject({ done: false, value: { value: 1 } });
  expect(step).toHaveBeenCalledTimes(1);
  for (let count = 2; count <= 5; count++) {
    expect(await iterator.next()).toMatchObject({ done: false, value: { value: count } });
  }
  expect(await iterator.next()).toMatchObject({ done: true });
  expect(await observation.receipt).toMatchObject({ status: 'completed' });
  step.mockClear();
  const limited = await query.withBudget(ReadBudget.of({ records: 5, bytes: 256, work: 5 })).read();
  expect(await limited.receipt).toMatchObject({ status: 'budget-exhausted' });
  expect(step.mock.calls.length).toBeLessThan(5);
});

it('authorizes the projection before folding and only passes redacted properties to callbacks', async () => {
  const access = new TestAccess();
  const warp = await open(await repository(), {}, access);
  retained(await warp.as('alice').execute(intent.entity.add({
    subject: 'task:one', properties: { title: 'public', secret: 'private', extra: 'unselected' },
  })));
  const authorize = access.authorizeRead.bind(access);
  using policy = vi.spyOn(access, 'authorizeRead').mockImplementation(async request => {
    return request.projection?.redact?.includes('secret') ? authorize(request) : new WarpAccessDenied('projection denied');
  });
  using scan = vi.spyOn(ConeReader.prototype, 'walkFamily');
  const initial = vi.fn(() => 0);
  const update = vi.fn((count: number, _trace: WitnessTrace) => count + 1);
  const emit = vi.fn((count: number) => count);
  const fields = {
    id: 'tasks.describe', version: 1, purpose: Purpose.of('tasks', 'display', 1),
    match: 'task:*', expose: ['title', 'secret'], distinctions: ['title', 'secret', 'extra'], initial, update, emit,
  };
  const optic = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader')));
  const denied = await optic.witness(StructuralObserver.fold(fields)).read();
  expect(await denied.receipt).toMatchObject({ status: 'refused', records: 0, bytes: 0 });
  expect(scan).not.toHaveBeenCalled();
  expect(initial).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  expect(emit).not.toHaveBeenCalled();
  const allowed = await optic.witness(StructuralObserver.fold({ ...fields, redact: ['secret'] })).read();
  expect(await allowed.receipt).toMatchObject({ status: 'completed' });
  expect(policy).toHaveBeenCalledTimes(2);
  expect(update.mock.calls).toEqual([[0, {
    kind: 'node', subject: 'task:one', properties: { title: 'public' }, distinctions: ['title'],
  }]]);
  expect(emit.mock.calls).toEqual([[1]]);
});

it('stops the family walk at the work limit when plenty of records and bytes are available', async () => {
  const warp = await open(await repository());
  retained(await warp.as('alice').execute(intent.node.add({ subject: 'task' })));
  const update = vi.fn((count: number) => count + 1);
  const observer = StructuralObserver.fold({
    id: 'tasks.work', version: 1, purpose: Purpose.of('tasks', 'count', 1),
    match: '*', distinctions: [], initial: () => 0, update, emit: count => count,
  });
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader'))).witness(observer);
  const limited = await query.withBudget(ReadBudget.of({ work: 1, bytes: 4096, records: 64 })).read();
  expect(await limited.receipt).toMatchObject({ status: 'budget-exhausted', records: 1, bytes: 0 });
  expect(update).not.toHaveBeenCalled();
});

it('skips the edge callback when cancellation wins during endpoint lookup', async () => {
  const warp = await open(await repository());
  retained(await warp.as('alice').execute([
    intent.node.add({ subject: 'a' }), intent.node.add({ subject: 'b' }),
    intent.edge.add({ from: 'a', to: 'b', label: 'link' }),
  ]));
  const update = vi.fn((count: number) => count + 1);
  const observer = StructuralObserver.fold({
    id: 'graph.count', version: 1, purpose: Purpose.of('graph', 'count', 1),
    match: '*', distinctions: [], initial: () => 0, update, emit: count => count,
  });
  const query = Optic(warp.forObserver(ObserverIdentity.of('person', 'reader'))).witness(observer);
  const observation = await query.read();
  const iterator = observation[Symbol.asyncIterator]();
  expect(await iterator.next()).toMatchObject({ value: { value: 1 } });
  expect(await iterator.next()).toMatchObject({ value: { value: 2 } });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const records = ConeReader.prototype.records;
  using endpoints = vi.spyOn(ConeReader.prototype, 'records').mockImplementation(async function (this: ConeReader, root, keys) {
    entered.resolve();
    await release.promise;
    return records.call(this, root, keys);
  });
  const pending = iterator.next();
  await entered.promise;
  const stopping = observation.cancel();
  release.resolve();
  expect(await pending).toMatchObject({ done: true });
  expect(await stopping).toMatchObject({ status: 'cancelled', bytes: 2 });
  expect(endpoints).toHaveBeenCalledOnce();
  expect(update).toHaveBeenCalledTimes(2);
});
