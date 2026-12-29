import { describe, expect, it } from 'vitest';
import { WriteHistoryUnavailableError } from '../../../../index.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';

describe('WriteHistoryUnavailableError (#1111)', () => {
  it('names the operation, keeps the failure it met, and carries its code', () => {
    const cause = new Error('repository is locked');

    const error = new WriteHistoryUnavailableError('open its basis', cause);

    expect(error).toBeInstanceOf(WarpError);
    expect(error).toMatchObject({ name: 'WriteHistoryUnavailableError', code: 'E_WRITE_HISTORY_UNAVAILABLE', context: { operation: 'open its basis' } });
    expect(error.cause).toBe(cause);
    expect(error.message).toBe('A write could not open its basis: repository is locked');
  });
});
