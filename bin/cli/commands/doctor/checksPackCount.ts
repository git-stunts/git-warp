/**
 * Doctor check for the pack count of the repository (#1041).
 *
 * @module cli/commands/doctor/checksPackCount
 */
import { PACK_COUNT_THRESHOLD } from '../../../../src/infrastructure/adapters/GitPackDirectory.ts';
import { CODES } from './codes.ts';
import type { DoctorContext, DoctorFinding } from './types.ts';

/** Reports the pack count against the threshold; no finding when the storage cannot count packs. */
export async function checkPackCount(ctx: Pick<DoctorContext, 'packs'>): Promise<DoctorFinding | null> {
  if (ctx.packs === null) {
    return null;
  }
  try {
    return packCountFinding(await ctx.packs.count());
  } catch (err) {
    return {
      id: 'pack-count', status: 'fail', code: CODES.CHECK_INTERNAL_ERROR,
      impact: 'operability', message: err instanceof Error ? err.message : String(err),
    };
  }
}

/** The second command also works where Git refuses the first; the integration test runs both (#1041). */
const FIX = 'Run `git repack --geometric=2 -d` in the repository. Git 2.39.5 refuses that command in a partial clone, and while '
  + '`repack.writeBitmaps` or `pack.writeBitmaps` is true: then run `git gc --cruft` when no git-warp process writes';

function packCountFinding(packs: number): DoctorFinding {
  const message = `Repository has ${packs} pack(s) (threshold: ${PACK_COUNT_THRESHOLD})`;
  const evidence = { packs, threshold: PACK_COUNT_THRESHOLD };
  if (packs <= PACK_COUNT_THRESHOLD) {
    return { id: 'pack-count', status: 'ok', code: CODES.PACK_COUNT_OK, impact: 'operability', message, evidence };
  }
  return {
    id: 'pack-count', status: 'warn', code: CODES.PACK_COUNT_EXCEEDED, impact: 'operability',
    message: `${message}; every Git process searches every pack`,
    fix: FIX,
    evidence,
  };
}
