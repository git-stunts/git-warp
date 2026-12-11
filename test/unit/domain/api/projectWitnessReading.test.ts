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

it('keeps witnessed absence separate from the values of surviving contenders', () => {
  const subject = 'removed';
  const key = 'title';
  const contenders = new RegisterPlurality({
    subject, key, winner: new ConcurrentValue({ writer: 'bob', value: 'b' }),
    siblings: [new ConcurrentValue({ writer: 'alice', value: 'a' })], overflow: 0, causality: 'underdetermined',
  });
  const absent = new OpticReading({ subject, key, present: false, value: null, plurality: [contenders] });
  const decode = vi.fn(() => 'projected');
  const answer = projectWitnessReading(absent, decode);
  expect(answer).toMatchObject({
    present: false, value: null, plurality: [{
      winner: { writer: 'bob', value: 'projected' }, siblings: [{ writer: 'alice', value: 'projected' }],
    }],
  });
  expect(decode.mock.calls).toEqual([['b'], ['a']]);
});

it('decodes a present null and skips the decoder for an absent property without contenders', () => {
  const fields = { subject: 'doc', key: 'title', value: null };
  const decode = vi.fn(() => 'present-null');
  expect(projectWitnessReading(new OpticReading({ ...fields, present: false }), decode)).toMatchObject({ value: null, present: false });
  expect(decode).not.toHaveBeenCalled();
  expect(projectWitnessReading(new OpticReading({ ...fields, present: true }), decode)).toMatchObject({ value: 'present-null', present: true });
  expect(decode.mock.calls).toEqual([[null]]);
});
