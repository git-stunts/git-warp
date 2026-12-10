import { afterEach, expect, it, vi } from 'vitest';
import { StructuralObserver, ObserverIdentity, Optic, Purpose, ReadBudget } from '../../../index.ts';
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
    match: 'task:*', expose: [], basis: [],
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
