import { describe, expect, it } from 'vitest';
import StructuralObserver from '../../../src/domain/api/StructuralObserver.ts';
import FoldReading from '../../../src/domain/api/FoldReading.ts';
import readingByteSize from '../../../src/domain/services/read/ReadingByteSize.ts';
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

  it('rejects invalid fold callbacks and malformed disclosure lists at declaration', () => {
    // @ts-expect-error A JavaScript caller supplied a value in place of its emit callback.
    expect(() => StructuralObserver.fold({ ...fields, emit: 3 })).toThrow('initialization, update and emission functions');
    // @ts-expect-error A JavaScript caller supplied a scalar disclosure list.
    expect(() => StructuralObserver.fold({ ...fields, expose: 'owner' })).toThrow('must be a string array');
  });

  it('snapshots emitted values and charges the canonical bytes of that snapshot', () => {
    const value = ['xy'];
    const reading = new FoldReading(value);
    value.push('later');
    expect(reading.value).toEqual(['xy']);
    expect(readingByteSize(reading)).toBe(6);
    // @ts-expect-error A callable value is outside the public reading value format.
    expect(() => new FoldReading(() => null)).toThrow('Invalid structural observer emission');
  });

  it('distinguishes unrestricted subject wildcards from narrower patterns', () => {
    const allSingle = StructuralObserver.fold({ ...fields, match: '*', distinctions: [] });
    const allList = StructuralObserver.fold({ ...fields, match: ['task:*', '*'], distinctions: [] });
    const doubleStar = StructuralObserver.fold({ ...fields, match: '**', distinctions: [] });
    const prefix = StructuralObserver.fold({ ...fields, match: 'task:*', distinctions: [] });
    const pair = StructuralObserver.fold({ ...fields, match: ['task:*', 'note:*'], distinctions: [] });
    expect(allSingle.plan.matchesAllSubjects()).toBe(true);
    expect(allList.plan.matchesAllSubjects()).toBe(true);
    expect(doubleStar.plan.matchesAllSubjects()).toBe(false);
    expect(prefix.plan.matchesAllSubjects()).toBe(false);
    expect(pair.plan.matchesAllSubjects()).toBe(false);
  });

  it.each([[''], [['']], [['task:*', '']]])('refuses the empty subject pattern %j', (match) => {
    expect(() => StructuralObserver.fold({ ...fields, match, distinctions: [] })).toThrow('non-empty');
  });

  it('orders projected property keys canonically regardless of insertion order', () => {
    const observer = StructuralObserver.fold({ ...fields, match: '*', redact: ['secret'], distinctions: [] });
    const projected = observer.projection({ z: 1, secret: 'hide', a: 2, m: 3 });
    expect(Object.keys(projected.properties)).toEqual(['a', 'm', 'z']);
  });

  it('rejects an empty disclosure key at construction', () => {
    expect(() => StructuralObserver.fold({ ...fields, expose: [''] })).toThrow('entries must be non-empty strings');
  });
});
