import { describe, expect, it } from 'vitest';
import { checkWholeHistory } from '../../../bin/cli/commands/doctor/checksWholeHistory.ts';
import { CODES } from '../../../bin/cli/commands/doctor/codes.ts';
import ShallowHistoryError from '../../../src/domain/errors/ShallowHistoryError.ts';

type Context = Parameters<typeof checkWholeHistory>[0];

function answering(writerHistoryCut: NonNullable<Context['history']>['writerHistoryCut']): Context {
  return { graphName: 'todos', history: { writerHistoryCut } };
}

describe('doctor whole-history check (#1677)', () => {
  it('reports a cut history as a failure and names the command', async () => {
    const cut = { commit: 'b'.repeat(40), parent: 'a'.repeat(40), ref: 'refs/warp/todos/writers/alice' };
    const refusal = new ShallowHistoryError(cut);
    await expect(checkWholeHistory(answering(async (graph) => await Promise.resolve(graph === 'todos' ? refusal : null)))).resolves.toEqual({
      id: 'whole-history', status: 'fail', code: CODES.HISTORY_SHALLOW, impact: 'data_integrity', message: refusal.message,
      fix: 'Run `git fetch --unshallow --refmap= <remote> refs/warp/todos/writers/alice`', evidence: cut,
    });
  });

  it('reports whole histories as healthy, and nothing when the storage cannot tell', async () => {
    await expect(checkWholeHistory(answering(async () => await Promise.resolve(null)))).resolves.toMatchObject({ status: 'ok', code: CODES.HISTORY_WHOLE });
    await expect(checkWholeHistory({ graphName: 'todos', history: null })).resolves.toBeNull();
  });

  it('reports a check that failed as an internal error', async () => {
    await expect(checkWholeHistory(answering(async () => await Promise.reject(new Error('unreadable')))))
      .resolves.toMatchObject({ id: 'whole-history', status: 'fail', code: CODES.CHECK_INTERNAL_ERROR, message: 'unreadable' });
  });
});
