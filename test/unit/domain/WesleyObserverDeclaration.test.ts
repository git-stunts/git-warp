import { expect, it } from 'vitest';
import Purpose from '../../../src/domain/api/Purpose.ts';
import Reading from '../../../src/domain/api/Reading.ts';
import { createObserver } from '../../../src/domain/api/ObserverRuntime.ts';

it('keeps the declared purpose and question version on the validated plan', () => {
  const purpose = Purpose.of('users', 'role-display', 1);
  const reading = Reading.property({ subject: 'alice', key: 'role' });
  const observer = createObserver({ id: 'users.role-of', purpose, version: 2 }, reading, value => value);
  expect(observer).toMatchObject({ id: 'users.role-of', purpose, version: 2, cardinality: 'exactly-one' });
  expect(() => createObserver({ id: 'users.role-of', purpose, version: 0 }, reading, value => value)).toThrow();
  expect(createObserver('undeclared', reading, value => value)).toMatchObject({ purpose: null, version: null });
});
