import { describe, expect, it } from 'vitest';
import OpticError from '../../../../src/domain/errors/OpticError.ts';
import OpticQuestionError from '../../../../src/domain/errors/OpticQuestionError.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';

describe('OpticQuestionError', () => {
  it('constructs with its own default code and empty context', () => {
    const error = new OpticQuestionError('invalid question');
    expect(error).toBeInstanceOf(WarpError);
    expect(error).toBeInstanceOf(OpticError);
    expect(error).toBeInstanceOf(OpticQuestionError);
    expect(error.name).toBe('OpticQuestionError');
    expect(error.code).toBe('E_OPTIC_QUESTION');
    expect(error.message).toBe('invalid question');
    expect(error.context).toEqual({});
  });

  it('accepts a custom code and context', () => {
    const error = new OpticQuestionError('bad key', { code: 'E_OPTIC_QUESTION_KEY', context: { key: '' } });
    expect(error.code).toBe('E_OPTIC_QUESTION_KEY');
    expect(error.context).toEqual({ key: '' });
  });

  it('keeps its default code for null, undefined or code-less options', () => {
    expect(new OpticQuestionError('a', null).code).toBe('E_OPTIC_QUESTION');
    expect(new OpticQuestionError('b', undefined).code).toBe('E_OPTIC_QUESTION');
    expect(new OpticQuestionError('c', { context: { at: 1 } })).toMatchObject({ code: 'E_OPTIC_QUESTION', context: { at: 1 } });
  });
});
