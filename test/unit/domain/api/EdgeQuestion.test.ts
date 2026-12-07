import { describe, expect, it } from 'vitest';
import EdgeQuestion from '../../../../src/domain/api/EdgeQuestion.ts';
import OpticEdgeReading from '../../../../src/domain/api/OpticEdgeReading.ts';
import OpticQuestion from '../../../../src/domain/api/OpticQuestion.ts';
import LifecyclePlurality from '../../../../src/domain/api/LifecyclePlurality.ts';
import OpticError from '../../../../src/domain/errors/OpticError.ts';
import OpticQuestionError from '../../../../src/domain/errors/OpticQuestionError.ts';

describe('EdgeQuestion (decision D1)', () => {
  it('names an edge the way a write does: from, to and label', () => {
    const question = new EdgeQuestion('task:1', 'person:ada', 'assignedTo');
    expect(question).toBeInstanceOf(OpticQuestion);
    expect(question).toMatchObject({ name: 'edge.presence/v1', from: 'task:1', to: 'person:ada', label: 'assignedTo' });
    expect(Object.isFrozen(question)).toBe(true);
  });

  it('refuses an empty endpoint or label with OpticQuestionError', () => {
    expect(() => new EdgeQuestion('', 'b', 'l')).toThrow(OpticQuestionError);
    expect(() => new EdgeQuestion('a', '', 'l')).toThrow(OpticQuestionError);
    expect(() => new EdgeQuestion('a', 'b', '')).toThrow(OpticQuestionError);
  });
});

describe('OpticEdgeReading', () => {
  it('is a frozen presence answer with frozen plurality', () => {
    const lifecycle = new LifecyclePlurality({
      element: { kind: 'edge', from: 'a', to: 'b', label: 'l' }, removedBy: ['alice'], editedBy: ['bob'], overflow: 0, causality: 'observed',
    });
    const reading = new OpticEdgeReading({ from: 'a', to: 'b', label: 'l', present: true, plurality: [lifecycle] });
    expect(reading).toMatchObject({ from: 'a', to: 'b', label: 'l', present: true });
    expect(reading.plurality).toEqual([lifecycle]);
    expect(Object.isFrozen(reading)).toBe(true);
    expect(Object.isFrozen(reading.plurality)).toBe(true);
    expect(new OpticEdgeReading({ from: 'a', to: 'b', label: 'l', present: false }).plurality).toEqual([]);
  });

  it('refuses an empty endpoint, an empty label or a non-boolean presence', () => {
    expect(() => new OpticEdgeReading({ from: '', to: 'b', label: 'l', present: true })).toThrow(OpticError);
    expect(() => new OpticEdgeReading({ from: 'a', to: '', label: 'l', present: true })).toThrow(OpticError);
    expect(() => new OpticEdgeReading({ from: 'a', to: 'b', label: '', present: true })).toThrow(OpticError);
    // @ts-expect-error present must be a boolean
    expect(() => new OpticEdgeReading({ from: 'a', to: 'b', label: 'l', present: 'yes' })).toThrow(OpticError);
  });

  it('carries a traversal depth only when a traversal emitted it (#1052, traversal ruling 3)', () => {
    expect(new OpticEdgeReading({ from: 'a', to: 'b', label: 'l', present: true }).depth).toBeNull();
    expect(new OpticEdgeReading({ from: 'a', to: 'b', label: 'l', present: true, depth: null }).depth).toBeNull();
    expect(new OpticEdgeReading({ from: 'a', to: 'b', label: 'l', present: true, depth: 2 }).depth).toBe(2);
  });

  it('refuses a depth below 1 or one that is not a safe integer: an edge is at least one step from the origin', () => {
    for (const depth of [0, -1, 1.5, Number.POSITIVE_INFINITY]) {
      expect(() => new OpticEdgeReading({ from: 'a', to: 'b', label: 'l', present: true, depth })).toThrow(OpticError);
    }
  });
});
