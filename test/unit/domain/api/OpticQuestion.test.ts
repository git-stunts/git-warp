import { describe, expect, it } from 'vitest';
import NodePropertyQuestion from '../../../../src/domain/api/NodePropertyQuestion.ts';
import NodeQuestion from '../../../../src/domain/api/NodeQuestion.ts';
import OpticQuestion from '../../../../src/domain/api/OpticQuestion.ts';
import OpticQuestionError from '../../../../src/domain/errors/OpticQuestionError.ts';

/** #1052: the question one read asks is a validated runtime value, dispatched by `instanceof`. */
describe('NodeQuestion', () => {
  it('names one node and the versioned presence question', () => {
    const question = new NodeQuestion('todo');
    expect(question).toBeInstanceOf(OpticQuestion);
    expect(question.subject).toBe('todo');
    expect(question.name).toBe('node.presence/v1');
    expect(Object.isFrozen(question)).toBe(true);
  });

  it('throws OpticQuestionError for a subject that is not a non-empty string', () => {
    expect(() => new NodeQuestion('')).toThrow(OpticQuestionError);
    // @ts-expect-error a runtime caller can pass a non-string
    expect(() => new NodeQuestion(null)).toThrow(expect.objectContaining({ code: 'E_OPTIC_QUESTION' }));
  });
});

describe('NodePropertyQuestion', () => {
  it('names one property of one node and the versioned property question', () => {
    const question = new NodePropertyQuestion('todo', 'title');
    expect(question).toBeInstanceOf(OpticQuestion);
    expect(question).not.toBeInstanceOf(NodeQuestion);
    expect(question).toMatchObject({ subject: 'todo', key: 'title', name: 'node.property/v1' });
    expect(Object.isFrozen(question)).toBe(true);
  });

  it('throws OpticQuestionError for an empty subject or key', () => {
    expect(() => new NodePropertyQuestion('', 'title')).toThrow(OpticQuestionError);
    expect(() => new NodePropertyQuestion('todo', '')).toThrow(OpticQuestionError);
    // @ts-expect-error a runtime caller can pass a non-string
    expect(() => new NodePropertyQuestion('todo', 7)).toThrow(OpticQuestionError);
  });

  it('keeps prototype names as ordinary keys', () => {
    expect(new NodePropertyQuestion('todo', '__proto__').key).toBe('__proto__');
  });
});
