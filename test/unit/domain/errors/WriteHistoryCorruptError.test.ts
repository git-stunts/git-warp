import { describe, expect, it } from 'vitest';
import { WriteHistoryCorruptError } from '../../../../index.ts';
import SyncError from '../../../../src/domain/errors/SyncError.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';

describe('WriteHistoryCorruptError (#1111)', () => {
  it('keeps the corruption it met and carries its code', () => {
    const cause = new SyncError('patch history is broken', { code: 'E_SYNC_PATCH_HISTORY' });

    const error = new WriteHistoryCorruptError(cause);

    expect(error).toBeInstanceOf(WarpError);
    expect(error).toMatchObject({ name: 'WriteHistoryCorruptError', code: 'E_WRITE_HISTORY_CORRUPT', context: { code: 'E_SYNC_PATCH_HISTORY' } });
    expect(error.cause).toBe(cause);
  });
});
