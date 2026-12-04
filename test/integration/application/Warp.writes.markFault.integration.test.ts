import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { intent } from '../../../advanced.ts';
import { GitStorage, IndeterminateWriteReceipt, RetainedWriteReceipt, UnpublishedWriteReceipt, Warp, WarpAccessDenied, WarpAddress, type WriteReceipt } from '../../../index.ts';
import type { WarpCompositionOverrideOptions } from '../../../testing.ts';
import CustodyIndeterminate from '../../../src/domain/services/custody/CustodyIndeterminate.ts';
import type ObservationAttemptId from '../../../src/domain/services/custody/ObservationAttemptId.ts';
import { CborPatchJournalAdapter } from '../../../src/infrastructure/adapters/CborPatchJournalAdapter.ts';
import GitWriteAttemptJournalAdapter from '../../../src/infrastructure/adapters/GitWriteAttemptJournalAdapter.ts';
import codec from '../../../src/infrastructure/codecs/CborCodec.ts';
import type ObservationCustodyPort from '../../../src/ports/ObservationCustodyPort.ts';
import { GRAPH, TestAccess, attemptRefs, disposeWarpFixtures, git, open, overrideWithFixedClock, repository, retained } from '../../helpers/WarpWriteFixture.ts';
import WriteRecoveryCustody from '../../helpers/WriteRecoveryCustody.ts';

/**
 * #1074 acceptance item 4 (review F-5): a process dies after the reported mark is durable and
 * before the receipt reaches its caller, on both mark paths. A reopened Warp lists the attempt
 * and reconciles it through the public API, and asking again gives the same answer.
 */
afterEach(async () => {
  vi.restoreAllMocks();
  await disposeWarpFixtures();
});

const clock = (): number => 1_000_000;
const unavailable = (): CustodyIndeterminate => new CustodyIndeterminate(new Error('store went away'));
const settleUnacknowledged = (custody: ObservationCustodyPort): ObservationCustodyPort => new WriteRecoveryCustody(custody, { settle: unavailable });

/**
 * The next reported mark is saved for real, and then its process dies: the call never returns, so
 * the receipt never reaches the caller. Resolves once the mark is durable.
 */
function dieAfterTheMark(): Promise<void> {
  const mark = GitWriteAttemptJournalAdapter.prototype.markReported;
  return new Promise((marked) => {
    vi.spyOn(GitWriteAttemptJournalAdapter.prototype, 'markReported').mockImplementationOnce(async function died(this: GitWriteAttemptJournalAdapter, attemptId: ObservationAttemptId, commit: string | null) {
      await mark.call(this, attemptId, commit);
      marked();
      return await new Promise<boolean>(() => { /* The process is gone. */ });
    });
  });
}

/** The pending record as Git holds it now: whether it is marked reported, and the commit it names. */
function durableMark(path: string): readonly [boolean, string | null] {
  const [ref = ''] = attemptRefs(path);
  const stored = codec.decode(execFileSync('git', ['cat-file', 'blob', git(path, ['rev-parse', ref])], { cwd: path }));
  if (stored === null || typeof stored !== 'object' || !('reported' in stored) || !('commit' in stored)) {
    throw new Error('expected a saved record');
  }
  return [stored.reported === true, typeof stored.commit === 'string' ? stored.commit : null];
}

/** A Warp in the process that dies: never closed, since its execute never returns. */
async function dyingWarp(path: string, overrides: WarpCompositionOverrideOptions = {}): Promise<Warp> {
  const access = new TestAccess();
  overrideWithFixedClock(access, overrides);
  return await Warp.open(WarpAddress.of(GitStorage.at(path), GRAPH), access);
}

async function attemptsOf(warp: Warp): Promise<readonly string[]> {
  const listed = await warp.as('alice').attempts();
  if (listed instanceof WarpAccessDenied) {
    throw new Error('expected a granted listing');
  }
  return listed;
}

/** What a receipt says, its private Coordinate and commit included, so two asks can be compared whole. */
function said(receipt: WriteReceipt | null): readonly [string, string | null, string | null, string | null] {
  const requirement = receipt instanceof IndeterminateWriteReceipt ? receipt.requirement : null;
  const cause = receipt instanceof UnpublishedWriteReceipt ? receipt.cause : null;
  const named = receipt instanceof RetainedWriteReceipt ? `${receipt.coordinate.toString()} ${receipt.publication.toString()}` : null;
  return [receipt?.constructor.name ?? 'null', requirement, cause, named];
}

describe('a process that dies after the reported mark is durable (#1074 item 4, review F-5)', () => {
  it('on the unretained path: a reopened Warp lists the attempt, recovers its retained outcome, and answers it again', async () => {
    const path = await repository();
    const dying = await dyingWarp(path, { wrapCustody: settleUnacknowledged });
    const marked = dieAfterTheMark();
    void dying.as('alice').execute(intent.node.add({ subject: 'doc' }));
    await marked;
    const [reported, commit] = durableMark(path);
    expect(reported).toBe(true);
    expect(commit).toMatch(/^[0-9a-f]{40}$/u);

    const warp = await open(path, { clock });
    const listed = await attemptsOf(warp);
    expect(listed).toHaveLength(1);
    const [attempt = ''] = listed;
    const first = await warp.as('alice').reconcile(attempt);
    expect(retained(first).publication.toString()).toBe(commit);
    expect(said(await warp.as('alice').reconcile(attempt))).toEqual(said(first));
    expect(await attemptsOf(warp)).toEqual(listed);
    expect(said(await (await open(path, { clock })).as('alice').reconcile(attempt))).toEqual(said(first));
  });

  it('on the indeterminate path: a reopened Warp lists the attempt, answers it the same while the chain cannot decide, then finally', async () => {
    const path = await repository();
    const dying = await dyingWarp(path);
    retained(await dying.as('alice').execute(intent.node.add({ subject: 'first' })));
    vi.spyOn(CborPatchJournalAdapter.prototype, 'appendPatch').mockRejectedValueOnce(new Error('disk went away'));
    const marked = dieAfterTheMark();
    void dying.as('alice').execute(intent.node.add({ subject: 'second' }));
    await marked;
    expect(durableMark(path)).toEqual([true, null]);

    const warp = await open(path, { clock });
    const listed = await attemptsOf(warp);
    // Pending attempts come first, then finalized ones: the first write's outcome is listed after it.
    expect(listed).toHaveLength(2);
    const [attempt = ''] = listed;
    const unresolved = await warp.as('alice').reconcile(attempt);
    expect(said(unresolved)).toEqual(['IndeterminateWriteReceipt', 'publication-unresolved', null, null]);
    expect(said(await warp.as('alice').reconcile(attempt))).toEqual(said(unresolved));
    expect(await attemptsOf(warp)).toEqual(listed);

    retained(await warp.as('alice').execute(intent.node.add({ subject: 'third' })));
    const final = await warp.as('alice').reconcile(attempt);
    expect(said(final)).toEqual(['UnpublishedWriteReceipt', null, 'stale-predecessor', null]);
    expect(said(await warp.as('alice').reconcile(attempt))).toEqual(said(final));
    expect(said(await (await open(path, { clock })).as('alice').reconcile(attempt))).toEqual(said(final));
  });
});
