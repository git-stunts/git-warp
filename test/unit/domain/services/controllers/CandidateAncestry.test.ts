import { describe, expect, it } from 'vitest';
import ShallowHistoryError from '../../../../../src/domain/errors/ShallowHistoryError.ts';
import isProvenPredecessor from '../../../../../src/domain/services/controllers/CandidateAncestry.ts';

const CUT = { commit: 'b'.repeat(40), parent: 'a'.repeat(40), ref: null };

describe('isProvenPredecessor (#1677)', () => {
  it.each([true, false])('gives the answer of the history: %s', async (answer) => {
    const isAncestor = async (ancestor: string, descendant: string): Promise<boolean> =>
      await Promise.resolve(ancestor === 'old' && descendant === 'new' && answer);
    expect(await isProvenPredecessor({ isAncestor }, 'old', 'new')).toBe(answer);
  });

  it('has no proof when the cut of a shallow clone hides the answer, or when the history cannot tell', async () => {
    expect(await isProvenPredecessor({ isAncestor: async () => await Promise.reject(new ShallowHistoryError(CUT)) }, 'old', 'new')).toBe(false);
    expect(await isProvenPredecessor({}, 'old', 'new')).toBe(false);
  });

  it('passes each other failure on', async () => {
    await expect(isProvenPredecessor({ isAncestor: async () => await Promise.reject(new Error('disk')) }, 'old', 'new')).rejects.toThrow('disk');
  });
});
