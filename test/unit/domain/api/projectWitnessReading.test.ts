import { expect, it, vi } from 'vitest';
import ConcurrentValue from '../../../../src/domain/api/ConcurrentValue.ts';
import LifecyclePlurality from '../../../../src/domain/api/LifecyclePlurality.ts';
import OpticReading from '../../../../src/domain/api/OpticReading.ts';
import RegisterPlurality from '../../../../src/domain/api/RegisterPlurality.ts';
import projectWitnessReading from '../../../../src/domain/api/projectWitnessReading.ts';

it('projects each register contender once and preserves the independent lifecycle evidence', () => {
  const subject = 'doc';
  const key = 'title';
  const lifecycle = new LifecyclePlurality({ element: { kind: 'node', subject }, removedBy: ['carol'], editedBy: ['bob'], overflow: 0, causality: 'underdetermined' });
  const register = new RegisterPlurality({
    subject, key, winner: new ConcurrentValue({ writer: 'bob', value: 'secret-b' }),
    siblings: [new ConcurrentValue({ writer: 'alice', value: 'secret-a' })], overflow: 1, causality: 'underdetermined',
  });
  const trace = new OpticReading({ subject, key, present: true, value: register.winner.value, plurality: [register, lifecycle] });
  const decode = vi.fn(() => ({ disclosed: true }));
  const answer = projectWitnessReading(trace, decode);
  expect(answer.value).toEqual({ disclosed: true });
  expect(answer.plurality).toMatchObject([{
    winner: { writer: 'bob', value: { disclosed: true } },
    siblings: [{ writer: 'alice', value: { disclosed: true } }], overflow: 1, causality: 'underdetermined',
  }, lifecycle]);
  expect(answer.plurality[1]).toBe(lifecycle);
  expect(decode.mock.calls).toEqual([['secret-b'], ['secret-a']]);
});
