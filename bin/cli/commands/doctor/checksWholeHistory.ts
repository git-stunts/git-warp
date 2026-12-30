/**
 * Doctor check for a history that a shallow clone cut (#1677).
 *
 * @module cli/commands/doctor/checksWholeHistory
 */
import { CODES } from './codes.ts';
import type { DoctorContext, DoctorFinding } from './types.ts';

/** Reports a writer history that stops at the cut of a shallow clone; no finding when the storage cannot tell. */
export async function checkWholeHistory(ctx: Pick<DoctorContext, 'history' | 'graphName'>): Promise<DoctorFinding | null> {
  if (ctx.history === null) {
    return null;
  }
  try {
    return wholeHistoryFinding(await ctx.history.writerHistoryCut(ctx.graphName));
  } catch (err) {
    return {
      id: 'whole-history', status: 'fail', code: CODES.CHECK_INTERNAL_ERROR,
      impact: 'data_integrity', message: err instanceof Error ? err.message : String(err),
    };
  }
}

function wholeHistoryFinding(shallow: Awaited<ReturnType<NonNullable<DoctorContext['history']>['writerHistoryCut']>>): DoctorFinding {
  if (shallow === null) {
    return {
      id: 'whole-history', status: 'ok', code: CODES.HISTORY_WHOLE,
      impact: 'data_integrity', message: 'Each writer history is whole',
    };
  }
  return {
    id: 'whole-history', status: 'fail', code: CODES.HISTORY_SHALLOW,
    impact: 'data_integrity', message: shallow.message,
    fix: `Run \`${shallow.repair}\``,
    evidence: { ...shallow.cut },
  };
}
