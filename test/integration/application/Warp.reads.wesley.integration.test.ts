import { afterEach, expect, it, vi } from 'vitest';
import { createObserver, intent, reading } from '../../../advanced.ts';
import { type OpticAnswer, ObserverIdentity, Optic, Purpose, ReadBudget, WarpAccessDenied, WarpReadGrant } from '../../../index.ts';
import { users } from '../../fixtures/generated-sdk/users.generated.ts';
import { disposeWarpFixtures, open, repository, retained, TestAccess } from '../../helpers/WarpWriteFixture.ts';

// Use the source entry points for the generated SDK and the Warp under test.
vi.mock('@git-stunts/git-warp', async () => await import('../../../index.ts'));
vi.mock('@git-stunts/git-warp/advanced', async () => await import('../../../advanced.ts'));

afterEach(disposeWarpFixtures);

it('runs the generated role observer under its schema purpose and the selected identity', async () => {
  const access = new TestAccess();
  const warp = await open(await repository(), {}, access);
  retained(await warp.as('alice').execute([
    intent.node.add({ subject: 'user:alice' }),
    intent.property.set({ subject: 'user:alice', key: 'role', value: 'editor' }),
  ]));
  const authorize = vi.spyOn(access, 'authorizeRead');
  const identity = ObserverIdentity.of('person', 'recipient');
  const plan = users.observers.roleOf({ subject: 'user:alice' });
  const observation = await Optic(warp.forObserver(identity)).witness(plan).read();
  const values: OpticAnswer[] = [];
  for await (const reading of observation) { values.push(reading); }
  expect(values).toEqual([expect.objectContaining({ value: 'editor' })]);
  expect(await observation.receipt).toMatchObject({ status: 'completed' });
  expect(authorize).toHaveBeenCalledWith(expect.objectContaining({
    observer: identity, purpose: plan.purpose, subject: 'user:alice', key: 'role',
    question: 'users.role-of/v1',
  }));
});

it('rejects a different caller purpose on either side of the witness selector', async () => {
  const access = new TestAccess();
  const warp = await open(await repository(), {}, access);
  const authorize = vi.spyOn(access, 'authorizeRead');
  const optic = Optic(warp.forObserver(ObserverIdentity.of('person', 'recipient')));
  const other = Purpose.of('users', 'audit', 1);
  const plan = users.observers.roleOf({ subject: 'user:alice' });
  await expect(optic.forPurpose(other).witness(plan).read()).rejects.toThrow('declared purpose');
  await expect(optic.witness(plan).forPurpose(other).read()).rejects.toThrow('declared purpose');
  expect(authorize).not.toHaveBeenCalled();
});

it('emits no generated reading when access denies the property under the declared purpose', async () => {
  const access = new TestAccess();
  const warp = await open(await repository(), {}, access);
  vi.spyOn(access, 'authorizeRead').mockResolvedValue(new WarpAccessDenied('role is private'));
  const plan = users.observers.roleOf({ subject: 'user:alice' });
  const observation = await Optic(warp.forObserver(ObserverIdentity.of('person', 'recipient'))).witness(plan).read();
  expect(await observation[Symbol.asyncIterator]().next()).toMatchObject({ done: true });
  expect(await observation.receipt).toMatchObject({ status: 'refused', records: 0, bytes: 0 });
});

it('exhausts a byte grant before passing an oversized trace to the observer', async () => {
  const access = new TestAccess();
  const warp = await open(await repository(), {}, access);
  retained(await warp.as('alice').execute([
    intent.node.add({ subject: 'user:alice' }),
    intent.property.set({ subject: 'user:alice', key: 'role', value: 'editor' }),
  ]));
  vi.spyOn(access, 'authorizeRead').mockResolvedValue(new WarpReadGrant({
    authority: 'reader', budget: ReadBudget.of({ records: 1, bytes: 2, work: 1 }),
  }));
  const decode = vi.fn(() => '');
  const plan = createObserver({ id: 'users.abbreviate-role', version: 1, purpose: Purpose.of('users', 'role-display', 1) },
    reading.property({ subject: 'user:alice', key: 'role' }), decode);
  const observation = await Optic(warp.forObserver(ObserverIdentity.of('person', 'recipient'))).witness(plan).read();
  expect(await observation.receipt).toMatchObject({ status: 'budget-exhausted', records: 1 });
  expect(decode).not.toHaveBeenCalled();
});

it('streams the generated many-role plan at one basis and stops at the aggregate record grant', async () => {
  const access = new TestAccess();
  const warp = await open(await repository(), {}, access);
  const writer = warp.as('alice');
  retained(await writer.execute(['first', 'second', 'third'].flatMap((subject) => [
    intent.node.add({ subject }),
    intent.property.set({ subject, key: 'role', value: subject }),
  ])));
  const authorize = vi.spyOn(access, 'authorizeRead').mockResolvedValue(new WarpReadGrant({
    authority: 'reader', budget: ReadBudget.of({ records: 2, bytes: 256, work: 2 }),
  }));
  const plan = users.observers.rolesOf({ subjects: ['first', 'second', 'third'] });
  const observation = await Optic(warp.forObserver(ObserverIdentity.of('person', 'recipient'))).witness(plan).read();
  const iterator = observation[Symbol.asyncIterator]();
  expect(await iterator.next()).toMatchObject({ done: false, value: { value: 'first' } });
  expect(authorize.mock.calls.map(([request]) => request.subject)).not.toContain('second');
  retained(await writer.execute(intent.property.set({ subject: 'second', key: 'role', value: 'later' })));
  expect(await iterator.next()).toMatchObject({ done: false, value: { value: 'second' } });
  expect(await iterator.next()).toMatchObject({ done: true });
  expect(await observation.receipt).toMatchObject({ status: 'budget-exhausted', records: 2 });
  expect(authorize.mock.calls.map(([request]) => request.subject)).toContain('second');
  expect(authorize.mock.calls.map(([request]) => request.subject)).not.toContain('third');
});

it.each(['single', 'many'])('reports an absent role under the generated %s string observer', async cardinality => {
  const warp = await open(await repository());
  const subject = 'user:missing';
  const plan = cardinality === 'single' ? users.observers.roleOf({ subject }) : users.observers.rolesOf({ subjects: [subject] });
  const observation = await Optic(warp.forObserver(ObserverIdentity.of('person', 'reader'))).witness(plan).read();
  expect(await Array.fromAsync(observation)).toMatchObject([{ subject, key: 'role', value: null, present: false }]);
  expect(await observation.receipt).toMatchObject({ status: 'completed', records: 1, bytes: 0 });
});
