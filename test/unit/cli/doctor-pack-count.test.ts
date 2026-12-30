import { describe, expect, it } from 'vitest';
import { checkPackCount } from '../../../bin/cli/commands/doctor/checksPackCount.ts';
import { CODES } from '../../../bin/cli/commands/doctor/codes.ts';
import { PACK_COUNT_THRESHOLD } from '../../../src/infrastructure/adapters/GitPackDirectory.ts';

function counted(packs: number): Parameters<typeof checkPackCount>[0] {
  return { packs: { count: async () => await Promise.resolve(packs) } };
}

describe('doctor pack-count check (#1041)', () => {
  it('reports the pack count at the threshold as healthy', async () => {
    await expect(checkPackCount(counted(PACK_COUNT_THRESHOLD))).resolves.toEqual({
      id: 'pack-count', status: 'ok', code: CODES.PACK_COUNT_OK, impact: 'operability',
      message: `Repository has ${String(PACK_COUNT_THRESHOLD)} pack(s) (threshold: ${String(PACK_COUNT_THRESHOLD)})`,
      evidence: { packs: PACK_COUNT_THRESHOLD, threshold: PACK_COUNT_THRESHOLD },
    });
  });

  it('warns above the threshold and names the repair commands', async () => {
    const packs = PACK_COUNT_THRESHOLD + 1;
    await expect(checkPackCount(counted(packs))).resolves.toEqual({
      id: 'pack-count', status: 'warn', code: CODES.PACK_COUNT_EXCEEDED, impact: 'operability',
      message: `Repository has ${String(packs)} pack(s) (threshold: ${String(PACK_COUNT_THRESHOLD)}); every Git process searches every pack`,
      fix: 'Run `git repack --geometric=2 -d` in the repository. Git 2.39.5 refuses that command in a partial clone, and while '
        + '`repack.writeBitmaps` or `pack.writeBitmaps` is true: then run `git gc --cruft` when no git-warp process writes',
      evidence: { packs, threshold: PACK_COUNT_THRESHOLD },
    });
  });

  it('gives no finding when the storage cannot count packs', async () => {
    await expect(checkPackCount({ packs: null })).resolves.toBeNull();
  });

  it('reports a count that failed as an internal error', async () => {
    const packs = { count: async (): Promise<number> => await Promise.reject(new Error('unreadable')) };
    await expect(checkPackCount({ packs })).resolves.toMatchObject({
      id: 'pack-count', status: 'fail', code: CODES.CHECK_INTERNAL_ERROR, impact: 'operability', message: 'unreadable',
    });
  });
});
