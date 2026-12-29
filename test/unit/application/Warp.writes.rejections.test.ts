import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitRepositoryLockedError } from '@git-stunts/plumbing/errors';
import { intent } from '../../../advanced.ts';
import { WarpWriteGrant, WriteHistoryCorruptError, WriteHistoryUnavailableError, type Warp } from '../../../index.ts';
import OperationPolicyExhaustedError from '../../../src/domain/errors/OperationPolicyExhaustedError.ts';
import WriteAttemptJournalUnavailableError from '../../../src/domain/errors/WriteAttemptJournalUnavailableError.ts';
import { buildWriterRef, buildWritersPrefix } from '../../../src/domain/utils/RefLayout.ts';
import GitTimelineHistoryAdapter from '../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import GitWriteAttemptJournalAdapter from '../../../src/infrastructure/adapters/GitWriteAttemptJournalAdapter.ts';
import { GRAPH, TestAccess, attemptRefs, disposeWarpFixtures, git, open, repository, retained, tip, unpublished } from '../../helpers/WarpWriteFixture.ts';

/*
 * #1111: a caller tells a corruption rejection of `execute()` from a possibly transient one with
 * `instanceof`, importing the classes only from the package root.
 */
afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

const LOCKED = new GitRepositoryLockedError('Git command failed: repository is locked', 'ExecutionOrchestrator.orchestrate', { code: 128, stderr: 'fatal: Unable to create index.lock' });

/** A repository where alice has written `x`. */
async function seeded(): Promise<string> {
  const path = await repository();
  const first = await open(path);
  retained(await first.as('alice').execute(intent.node.add({ subject: 'x' })));
  await first.close();
  return path;
}

/** What bob's write of `y` rejects with, or null when it returns a receipt. */
async function rejectionOf(warp: Warp): Promise<Error | null> {
  return await warp.as('bob').execute(intent.node.add({ subject: 'y' })).then(() => null, (error: Error) => error);
}

describe('execute() rejections a caller identifies from the package root (#1111)', () => {
  it('rejects every retry with WriteHistoryCorruptError when a writer ref names the patch of another writer', async () => {
    const path = await seeded();
    git(path, ['update-ref', buildWriterRef(GRAPH, 'mallory'), tip(path, 'alice') ?? '']);
    const warp = await open(path);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const rejection = await rejectionOf(warp);
      expect(rejection).toMatchObject({ code: 'E_WRITE_HISTORY_CORRUPT', cause: { code: 'E_SYNC_PATCH_HISTORY' } });
      expect(rejection).toBeInstanceOf(WriteHistoryCorruptError);
      expect(rejection).not.toBeInstanceOf(WriteHistoryUnavailableError);
    }
    expect(tip(path, 'bob')).toBeNull();
    expect(attemptRefs(path)).toEqual([]);
  });

  it('rejects with WriteHistoryUnavailableError when the patch feed meets a held lock, then writes once it clears', async () => {
    const path = await seeded();
    const warp = await open(path);
    const readRefTargets = GitTimelineHistoryAdapter.prototype.readRefTargets;
    let failed = 0;
    vi.spyOn(GitTimelineHistoryAdapter.prototype, 'readRefTargets').mockImplementation(async function (this: GitTimelineHistoryAdapter, ...args: Parameters<typeof readRefTargets>) {
      if (failed === 0 && args[0] === buildWritersPrefix(GRAPH)) {
        failed += 1;
        throw LOCKED;
      }
      return await readRefTargets.apply(this, args);
    });

    const rejection = await rejectionOf(warp);

    expect(failed).toBe(1);
    expect(rejection).toMatchObject({ code: 'E_WRITE_HISTORY_UNAVAILABLE', cause: LOCKED });
    expect(rejection).toBeInstanceOf(WriteHistoryUnavailableError);
    expect(rejection).not.toBeInstanceOf(WriteHistoryCorruptError);
    expect(tip(path, 'bob')).toBeNull();
    expect(attemptRefs(path)).toEqual([]);
    retained(await warp.as('bob').execute(intent.node.add({ subject: 'y' })));
  });

  it('rejects with WriteHistoryUnavailableError when a lock outlasts the retries of the writer runtime host, then writes once it clears', async () => {
    const path = await seeded();
    const warp = await open(path);
    const exhausted = new OperationPolicyExhaustedError(4, LOCKED);
    const readRef = GitTimelineHistoryAdapter.prototype.readRef;
    let failed = 0;
    vi.spyOn(GitTimelineHistoryAdapter.prototype, 'readRef').mockImplementation(async function (this: GitTimelineHistoryAdapter, ref: string) {
      if (failed === 0 && ref === buildWriterRef(GRAPH, 'bob')) {
        failed += 1;
        throw exhausted;
      }
      return await readRef.call(this, ref);
    });

    const rejection = await rejectionOf(warp);

    expect(failed).toBe(1);
    expect(rejection).toMatchObject({ code: 'E_WRITE_HISTORY_UNAVAILABLE', cause: exhausted });
    expect(rejection).toBeInstanceOf(WriteHistoryUnavailableError);
    expect(tip(path, 'bob')).toBeNull();
    expect(attemptRefs(path)).toEqual([]);
    retained(await warp.as('bob').execute(intent.node.add({ subject: 'y' })));
  });

  it('returns a receipt, not a rejection, when the attempt journal cannot finish a stopped attempt', async () => {
    const path = await repository();
    let authority = 'first';
    const access = new TestAccess();
    vi.spyOn(access, 'authorizeWrite').mockImplementation(async () => {
      const grant = new WarpWriteGrant({ authority, budget: { records: 9, bytes: 9999, work: 9 } });
      authority = 'second';
      return await Promise.resolve(grant);
    });
    const warp = await open(path, {}, access);
    const finalize = vi.spyOn(GitWriteAttemptJournalAdapter.prototype, 'finalize')
      .mockRejectedValueOnce(new WriteAttemptJournalUnavailableError('finalize a record', LOCKED));

    const receipt = unpublished(await warp.as('bob').execute(intent.node.add({ subject: 'y' })));

    expect(finalize).toHaveBeenCalledTimes(1);
    expect(receipt.cause).toBe('authority-changed');
    expect(tip(path, 'bob')).toBeNull();
  });
});
