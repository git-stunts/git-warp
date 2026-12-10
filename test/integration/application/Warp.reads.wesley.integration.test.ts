import { afterEach, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { ObserverIdentity, Optic } from '../../../index.ts';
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
  const values = [];
  for await (const reading of observation) { values.push(reading); }
  expect(values).toEqual([expect.objectContaining({ value: 'editor' })]);
  expect(await observation.receipt).toMatchObject({ status: 'completed' });
  expect(authorize).toHaveBeenCalledWith(expect.objectContaining({
    observer: identity, purpose: plan.purpose, subject: 'user:alice', key: 'role',
    question: 'users.role-of/v1',
  }));
});
