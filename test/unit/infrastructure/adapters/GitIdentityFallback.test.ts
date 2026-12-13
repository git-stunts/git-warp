import { describe, expect, it } from 'vitest';
import {
  FALLBACK_GIT_EMAIL,
  FALLBACK_GIT_NAME,
  resolveCommitIdentityEnv,
} from '../../../../src/infrastructure/adapters/GitIdentityFallback.ts';

describe('GitIdentityFallback (#1454)', () => {
  it('overrides whitespace-only callerEnv identity entries with deterministic fallbacks', async () => {
    const emptyConfig = async (): Promise<string | null> => null;

    const env = await resolveCommitIdentityEnv(
      emptyConfig,
      {
        GIT_AUTHOR_NAME: '  ',
        GIT_COMMITTER_EMAIL: '',
        GIT_AUTHOR_EMAIL: 'caller@example.test',
      },
      {},
    );

    expect(env).toEqual({
      GIT_AUTHOR_NAME: FALLBACK_GIT_NAME,
      GIT_COMMITTER_NAME: FALLBACK_GIT_NAME,
      GIT_AUTHOR_EMAIL: 'caller@example.test',
      GIT_COMMITTER_EMAIL: FALLBACK_GIT_EMAIL,
    });
  });
});
