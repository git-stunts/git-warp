import GitPlumbingRuntime from '@git-stunts/plumbing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AdapterValidationError from '../../../../src/domain/errors/AdapterValidationError.ts';
import { openDefaultGitPlumbing }
  from '../../../../src/infrastructure/adapters/GitPlumbingRuntimeAdapter.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GitPlumbingRuntimeAdapter', () => {
  it('opens the dependency runtime behind the typed WARP plumbing boundary', async () => {
    const plumbing = await openDefaultGitPlumbing(process.cwd());

    expect(plumbing.emptyTree).toMatch(/^[0-9a-f]{40,64}$/u);
    expect(plumbing.execute).toBeTypeOf('function');
    expect(plumbing.executeStream).toBeTypeOf('function');
  });

  it('wraps Error and non-Error createDefault failures in AdapterValidationError (#1454)', async () => {
    vi.spyOn(GitPlumbingRuntime, 'createDefault').mockRejectedValueOnce(new Error('Invalid working directory: /bad/dir'));
    const badOpening = openDefaultGitPlumbing('/bad/dir');
    await expect(badOpening).rejects.toBeInstanceOf(AdapterValidationError);
    await expect(badOpening).rejects.toMatchObject({
      message: 'Invalid working directory: /bad/dir',
      context: { cwd: '/bad/dir' },
    });

    vi.spyOn(GitPlumbingRuntime, 'createDefault').mockRejectedValueOnce('raw-failure');
    const rawOpening = openDefaultGitPlumbing('/raw/dir');
    await expect(rawOpening).rejects.toBeInstanceOf(AdapterValidationError);
    await expect(rawOpening).rejects.toMatchObject({
      message: 'Invalid working directory: /raw/dir',
      context: { cwd: '/raw/dir' },
    });
  });
});
