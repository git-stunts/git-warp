import { describe, expect, it } from 'vitest';
import StructuralObserver from '../../../src/domain/api/StructuralObserver.ts';
import Purpose from '../../../src/domain/api/Purpose.ts';

const fields = {
  id: 'task.count',
  purpose: Purpose.of('tasks', 'display', 1),
  version: 1,
  match: ['task:*', 'note:*'],
  distinctions: ['status', 'owner'],
  initial: () => 0,
  update: (count: number) => count + 1,
  emit: (count: number) => count,
};

describe('StructuralObserver', () => {
  it('creates independent fold memory for each reading session', () => {
    const observer = StructuralObserver.fold(fields);
    const trace = { kind: 'node', subject: 'task:a', properties: {}, distinctions: [] } as const;
    const first = observer.start();
    const second = observer.start();
    expect([first(trace), first(trace), second(trace)]).toEqual([1, 2, 1]);
  });

  it('keeps configured match patterns and excludes redacted distinctions', () => {
    const observer = StructuralObserver.fold({ ...fields, expose: ['status', 'owner'], redact: ['owner'] });
    expect(observer.matches('note:1')).toBe(true);
    expect(observer.matches('user:1')).toBe(false);
    expect(observer.projection({ status: 'open', owner: 'alice', title: 'private' })).toEqual({
      properties: { status: 'open' }, distinctions: ['status'],
    });
    expect(observer.plan.toConfig()).toEqual({
      match: ['task:*', 'note:*'], expose: ['status', 'owner'], redact: ['owner'], distinctions: ['status', 'owner'],
    });
  });

  it('exposes available properties when disclosure lists are omitted', () => {
    const observer = StructuralObserver.fold({ ...fields, match: '*', distinctions: [] });
    expect(observer.matches('task:a')).toBe(true);
    expect(observer.plan.toConfig()).toEqual({ match: '*' });
    expect(observer.projection({ owner: 'alice' })).toEqual({ properties: { owner: 'alice' }, distinctions: [] });
  });

  it.each([0, 1.5])('rejects unsupported question version %s', version => {
    expect(() => StructuralObserver.fold({ ...fields, version })).toThrow('positive question version');
  });

  it('rejects an empty disclosure key at construction', () => {
    expect(() => StructuralObserver.fold({ ...fields, expose: [''] })).toThrow('entries must be non-empty strings');
  });
});
