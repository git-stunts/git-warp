import { expect, it } from 'vitest';
import { queryRoleOfOperation, queryRolesOfOperation } from '../../fixtures/generated-sdk/users.wesley.generated.ts';

it('declares a versioned question and typed purpose for each generated role observer', () => {
  for (const operation of [queryRoleOfOperation, queryRolesOfOperation]) {
    expect(operation.directives.observer).toMatchObject({
      version: 1,
      purpose: { namespace: 'users', name: 'role-display', version: 1 },
    });
  }
});
