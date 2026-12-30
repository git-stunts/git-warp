import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, assert, describe, expect, it, vi } from 'vitest';
import { GitRepositoryLockedError } from '@git-stunts/plumbing/errors';
import { intent } from '../../../advanced.ts';
import { RetentionStoreOpenError, WarpWriteGrant, WriteHistoryCorruptError, WriteHistoryUnavailableError, type Warp } from '../../../index.ts';
import OperationPolicyExhaustedError from '../../../src/domain/errors/OperationPolicyExhaustedError.ts';
import WriteAttemptJournalUnavailableError from '../../../src/domain/errors/WriteAttemptJournalUnavailableError.ts';
import { buildAllocationFloorRef, buildCheckpointRef, buildWriterRef, buildWritersPrefix } from '../../../src/domain/utils/RefLayout.ts';
import { buildConeHeadRef } from '../../../src/domain/utils/ConeRefLayout.ts';
import codec from '../../../src/infrastructure/codecs/CborCodec.ts';
import GitTimelineHistoryAdapter from '../../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import GitWriteAttemptJournalAdapter from '../../../src/infrastructure/adapters/GitWriteAttemptJournalAdapter.ts';
import { GRAPH, TestAccess, attemptRefs, checkpointed, disposeWarpFixtures, git, materialized, open, repository, retained, tip, unpublished } from '../../helpers/WarpWriteFixture.ts';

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
    const foreign = tip(path, 'alice');
    assert.isNotNull(foreign);
    git(path, ['update-ref', buildWriterRef(GRAPH, 'mallory'), foreign]);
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

/** The ref of the retention ledger, which is the same for this graph in every repository. */
async function ledgerRef(): Promise<string> {
  return git(await seeded(), ['for-each-ref', '--format=%(refname)', 'refs/cas/reservations/']);
}

/** Holds the lock of `ref` as a running Git process does, and answers how to release it. */
function heldLock(path: string, ref: string): () => void {
  const lock = join(path, '.git', `${ref}.lock`);
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, '');
  return () => {
    expect(existsSync(lock)).toBe(true);
    unlinkSync(lock);
  };
}

/*
 * No spy and no injected failure: Git or the retention store itself fails on what each test did to
 * the repository. The real fault of the corruption class, a writer ref that names the patch of
 * another writer, is in the first test above.
 */
describe('execute() rejections from a real fault in the repository (#1111)', () => {
  it('rejects with WriteHistoryUnavailableError while a lock stops the runtime host of the writer, then writes once it clears', async () => {
    const path = await seeded();
    const warp = await open(path);
    retained(await warp.as('alice').execute(intent.node.add({ subject: 'the write path is open' })));
    const floor = buildAllocationFloorRef(GRAPH, 'bob');
    const release = heldLock(path, floor);

    const rejection = await rejectionOf(warp);
    release();

    expect(rejection).toBeInstanceOf(WriteHistoryUnavailableError);
    expect(rejection).not.toBeInstanceOf(WriteHistoryCorruptError);
    expect(rejection).toMatchObject({ code: 'E_WRITE_HISTORY_UNAVAILABLE', cause: { details: { stderr: expect.stringContaining(`${floor}.lock`) } } });
    expect(tip(path, 'bob')).toBeNull();
    expect(attemptRefs(path)).toEqual([]);
    retained(await warp.as('bob').execute(intent.node.add({ subject: 'y' })));
  });

  it.each([
    ['a counter above the safe integer range', /^counter: .*$/mu, 'counter: 99999999999999999999'],
    ['an empty writer', /^writer: .*$/mu, 'writer: '],
  ])('does not call %s in the allocation floor corrupt patch history, and only that writer stops', async (_name, line, damage) => {
    const path = await seeded();
    const floor = buildAllocationFloorRef(GRAPH, 'alice');
    const history = tip(path, 'alice');
    const record = join(path, 'floor.txt');
    writeFileSync(record, `${git(path, ['cat-file', 'blob', floor])}\n`.replace(line, damage));
    const damaged = git(path, ['hash-object', '-w', record]);
    git(path, ['update-ref', floor, damaged]);
    const warp = await open(path);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const rejection = await warp.as('alice').execute(intent.node.add({ subject: 'y' })).then(() => null, (error: Error) => error);
      expect(rejection).toMatchObject({ code: 'E_ALLOCATION_FLOOR_CORRUPT', message: expect.stringContaining(floor) });
      expect(rejection).not.toBeInstanceOf(WriteHistoryCorruptError);
      expect(rejection).not.toBeInstanceOf(WriteHistoryUnavailableError);
    }
    expect(tip(path, 'alice')).toBe(history);
    expect(git(path, ['rev-parse', floor])).toBe(damaged);
    retained(await warp.as('bob').execute(intent.node.add({ subject: 'y' })));
  });

  it('does not call a stored cone frontier with an invalid commit corrupt patch history, and writes again without that cone head', async () => {
    const path = await seeded();
    const head = buildConeHeadRef(GRAPH);
    const record = join(path, 'frontier.bin');
    writeFileSync(record, codec.encode({ kind: 'cone-frontier', writers: [['alice', 'nope', 1]] }));
    git(path, ['read-tree', `${head}^{tree}`]);
    git(path, ['update-index', '--add', '--cacheinfo', `100644,${git(path, ['hash-object', '-w', record])},frontier`]);
    git(path, ['update-ref', head, git(path, ['write-tree'])]);

    const rejection = await rejectionOf(await open(path));

    expect(rejection).toMatchObject({ name: 'ConeRecordError', code: 'E_CONE_RECORD_CORRUPT', cause: { code: 'E_CONE_RECORD_INVALID' } });
    expect(tip(path, 'bob')).toBeNull();

    // The operations guide gives this repair.
    git(path, ['update-ref', '-d', head]);
    retained(await (await open(path)).as('bob').execute(intent.node.add({ subject: 'y' })));
    expect((await materialized(path)).nodes).toEqual(['x', 'y']);
  });

  it.each([
    ['is not a checkpoint', ['-m', 'not a checkpoint']],
    ['lacks its trailers', ['-m', 'warp:checkpoint', '-m', 'eg-kind: checkpoint']],
  ])('does not call a checkpoint that %s corrupt patch history, and writes again without that checkpoint', async (_name, message) => {
    const path = await seeded();
    await checkpointed(path);
    const checkpoint = buildCheckpointRef(GRAPH);
    const damaged = git(path, ['commit-tree', git(path, ['rev-parse', `${checkpoint}^{tree}`]), ...message]);
    git(path, ['update-ref', checkpoint, damaged]);
    const history = tip(path, 'alice');
    const warp = await open(path);

    // Each writer opens a host, and each host reads the checkpoint, so no writer gets past it.
    for (const writer of ['alice', 'alice', 'bob']) {
      const rejection = await warp.as(writer).execute(intent.node.add({ subject: 'y' })).then(() => null, (error: Error) => error);
      expect(rejection).toMatchObject({
        name: 'PersistenceError', code: 'E_CHECKPOINT_UNSUPPORTED_STORAGE', message: expect.stringContaining(damaged), cause: { code: 'E_MESSAGE_CODEC' },
      });
      expect(rejection).not.toBeInstanceOf(WriteHistoryCorruptError);
      expect(rejection).not.toBeInstanceOf(WriteHistoryUnavailableError);
    }
    expect(tip(path, 'alice')).toBe(history);
    expect(tip(path, 'bob')).toBeNull();

    // The operations guide gives this repair.
    git(path, ['update-ref', '-d', checkpoint, damaged]);
    retained(await warp.as('alice').execute(intent.node.add({ subject: 'y' })));
    retained(await warp.as('bob').execute(intent.node.add({ subject: 'z' })));
    await checkpointed(path);
    expect((await materialized(path)).nodes).toEqual(['x', 'y', 'z']);
  });

  it('rejects every retry with RetentionStoreOpenError when the graph keeps another retention capacity', async () => {
    const path = await repository();
    const other = await open(path, { limit: 3 });
    retained(await other.as('alice').execute(intent.node.add({ subject: 'x' })));
    await other.close();
    const warp = await open(path);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const rejection = await rejectionOf(warp);
      expect(rejection).toBeInstanceOf(RetentionStoreOpenError);
      expect(rejection).toMatchObject({ code: 'E_WARP_RETENTION_OPEN', refusal: 'policy-mismatch' });
    }
    expect(tip(path, 'bob')).toBeNull();
  });

  it('rejects with RetentionStoreOpenError while a lock holds the retention ledger, then writes once it clears', async () => {
    const ledger = await ledgerRef();
    const path = await repository();
    const warp = await open(path);
    const release = heldLock(path, ledger);

    const rejection = await rejectionOf(warp);
    release();

    expect(rejection).toBeInstanceOf(RetentionStoreOpenError);
    expect(rejection).not.toBeInstanceOf(WriteHistoryUnavailableError);
    expect(rejection).toMatchObject({ code: 'E_WARP_RETENTION_OPEN', refusal: null });
    expect(rejection?.cause).toMatchObject({ message: expect.stringContaining(`${ledger}.lock`) });
    expect(tip(path, 'bob')).toBeNull();
    retained(await warp.as('bob').execute(intent.node.add({ subject: 'y' })));
  });
});
