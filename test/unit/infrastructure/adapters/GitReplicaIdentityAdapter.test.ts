import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { intent } from '../../../../advanced.ts';
import { LoggerPort, WarpAccessDenied, type LogFields } from '../../../../index.ts';
import { readWarpOpenOptions } from '../../../../src/application/WarpOpenOptions.ts';
import Coordinate from '../../../../src/domain/api/Coordinate.ts';
import IndeterminateWriteReceipt from '../../../../src/domain/api/IndeterminateWriteReceipt.ts';
import ReplicaIdentity from '../../../../src/domain/api/ReplicaIdentity.ts';
import RetainedWriteReceipt from '../../../../src/domain/api/RetainedWriteReceipt.ts';
import UnpublishedWriteReceipt from '../../../../src/domain/api/UnpublishedWriteReceipt.ts';
import UnretainedWriteReceipt from '../../../../src/domain/api/UnretainedWriteReceipt.ts';
import WriteAdmission from '../../../../src/domain/api/WriteAdmission.ts';
import WritePublication from '../../../../src/domain/api/WritePublication.ts';
import {
  attachReplicaIdentityToReceipt,
  publishedTipOfReceipt,
  resolveWriteReceiptIdentity,
} from '../../../../src/domain/api/WriteReceiptIdentity.ts';
import ShallowHistoryError from '../../../../src/domain/errors/ShallowHistoryError.ts';
import WarpError from '../../../../src/domain/errors/WarpError.ts';
import GitReplicaIdentityAdapter, {
  REPLICA_ID_STORAGE_ERROR_CODE,
  type ExclusiveWriteHandle,
  type ReplicaDivergenceHistory,
  type ReplicaStorageFs,
} from '../../../../src/infrastructure/adapters/GitReplicaIdentityAdapter.ts';
import type { CollectableStream, GitPlumbing } from '../../../../src/infrastructure/adapters/gitErrorClassification.ts';
import type RandomPort from '../../../../src/ports/RandomPort.ts';
import * as fixture from '../../../helpers/WarpWriteFixture.ts';

const COORD = Coordinate.parse(`warp-observation:1:${'a'.repeat(32)}:${'b'.repeat(64)}:${'c'.repeat(64)}`);
const PUB = new WritePublication('d'.repeat(40));
const ADMISSION = new WriteAdmission('derived', []);
const REPLICA_ONE = '11'.repeat(16);
const REPLICA_TWO = '22'.repeat(16);

type CodedError = Error & { code?: string };

function errnoError(code: string, message: string): CodedError {
  const err: CodedError = new Error(message);
  err.code = code;
  return err;
}

function fixedRandom(bytesList: readonly Uint8Array[]): RandomPort {
  let cursor = 0;
  return {
    randomBytes(length: number): Uint8Array {
      const next = bytesList[Math.min(cursor, bytesList.length - 1)] ?? new Uint8Array(length);
      cursor += 1;
      return next.subarray(0, length);
    },
  };
}

function fakeStream(
  payload: string | Buffer,
  finished?: Promise<{ readonly code?: number | null; readonly stderr?: string }>,
): CollectableStream {
  return {
    async *[Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
      // Unused when collect() is called directly.
    },
    collect: async () => payload,
    ...(finished === undefined ? {} : { finished }),
  };
}

function fakePlumbing(
  gitDir: string | Buffer | Error,
  finished?: Promise<{ readonly code?: number | null; readonly stderr?: string }>,
): GitPlumbing {
  return {
    emptyTree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    execute: async () => {
      throw new WarpError('unused', 'E_UNUSED');
    },
    executeStream: async () => {
      if (gitDir instanceof Error) {
        throw gitDir;
      }
      const output = typeof gitDir === 'string' ? `${gitDir}\n` : gitDir;
      return fakeStream(output, finished);
    },
  };
}

function fakeHistory(overrides: Partial<ReplicaDivergenceHistory> = {}): ReplicaDivergenceHistory {
  return {
    readRefTargets: async () => new Map<string, string>(),
    isAncestor: async () => false,
    ...overrides,
  };
}

function tipKeyPath(baseDir: string, graph: string, writer: string): string {
  const hash = createHash('sha256').update(`${graph}\0${writer}`, 'utf8').digest('hex');
  return path.resolve(baseDir, 'warp', 'published-tips', `${hash}.txt`);
}

function memoryFs(initial: ReadonlyMap<string, string> = new Map()): {
  readonly files: Map<string, string>;
  readonly fs: ReplicaStorageFs;
} {
  const files = new Map<string, string>(initial);
  const fs: ReplicaStorageFs = {
    mkdir: async () => undefined,
    open: async (target): Promise<ExclusiveWriteHandle> => {
      if (files.has(target)) {
        throw errnoError('EEXIST', `exists: ${target}`);
      }
      files.set(target, '');
      return {
        writeFile: async (data) => { files.set(target, data); },
        close: async () => undefined,
      };
    },
    readFile: async (target) => {
      const found = files.get(target);
      if (found === undefined) {
        throw errnoError('ENOENT', `missing: ${target}`);
      }
      return found;
    },
    link: async (existingPath, newPath) => {
      if (files.has(newPath)) {
        throw errnoError('EEXIST', `exists: ${newPath}`);
      }
      const content = files.get(existingPath);
      if (content === undefined) {
        throw errnoError('ENOENT', `missing: ${existingPath}`);
      }
      files.set(newPath, content);
    },
    rename: async (oldPath, newPath) => {
      const content = files.get(oldPath);
      if (content === undefined) {
        throw errnoError('ENOENT', `missing: ${oldPath}`);
      }
      files.set(newPath, content);
      files.delete(oldPath);
    },
    unlink: async (target) => {
      files.delete(target);
    },
  };
  return { files, fs };
}

class RecordingLogger extends LoggerPort {
  readonly warnings: Array<readonly [string, LogFields | undefined]> = [];
  override debug(): void {}
  override info(): void {}
  override warn(message: string, context?: LogFields): void { this.warnings.push([message, context]); }
  override error(): void {}
  override child(): LoggerPort { return this; }
}

afterEach(async () => {
  vi.restoreAllMocks();
  await fixture.disposeWarpFixtures();
});

describe('a replica in a shallow clone (#1677)', () => {
  const { writer } = ReplicaIdentity.create('alice', REPLICA_ONE);
  const [mine, theirs] = ['a'.repeat(40), 'b'.repeat(40)];
  const gitDir = path.resolve('/repo', '.git');
  const tipPath = tipKeyPath(gitDir, 'tasks', writer);
  const adapterWith = (failure: Error) => {
    const { fs, files } = memoryFs(new Map([
      [path.resolve(gitDir, 'warp', 'replica-id'), `${REPLICA_ONE}\n`], [tipPath, `${mine}\n`],
    ]));
    return { files, adapter: new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'), cwd: '/repo', fs, random: fixedRandom([new Uint8Array(16).fill(0x22)]),
      history: fakeHistory({
        readRefTargets: async (prefix) => await Promise.resolve(prefix === 'refs/warp/tasks/writers/'
          ? new Map([[`refs/warp/tasks/writers/${writer}`, mine]])
          : new Map([[`refs/remotes/origin/warp/tasks/writers/${writer}`, theirs]])),
        isAncestor: async () => await Promise.reject(failure),
      }),
    }) };
  };
  const hidden = new ShallowHistoryError({ commit: mine, parent: theirs, ref: null });

  it('takes a new identity when the cut hides how a remote tip relates, and records a tip without that proof', async () => {
    const { adapter, files } = adapterWith(hidden);
    expect((await adapter.resolveForWrite({ graph: 'tasks', actor: 'alice', fenceDivergence: true })).replica).not.toBe(REPLICA_ONE);
    await adapter.recordPublishedTip({ graph: 'tasks', writer, tipSha: theirs });
    expect(files.get(tipPath)?.trim()).toBe(theirs);
  });

  it('passes each other failure on', async () => {
    await expect(adapterWith(new Error('disk')).adapter.resolveForWrite({ graph: 'tasks', actor: 'alice', fenceDivergence: true })).rejects.toThrow('disk');
  });
});

describe('GitReplicaIdentityAdapter unit coverage (#1452)', () => {
  it('resolves $GIT_DIR via executeStream preserving trailing spaces, handles Buffer/exit codes, and rejects empty/failing outputs', async () => {
    const { fs, files } = memoryFs();
    const adapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git', Promise.resolve({ code: 0 })),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs,
    });

    const first = await adapter.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false });
    const second = await adapter.resolveForWrite({ graph: 'tasks', actor: 'alice', fenceDivergence: false });
    expect(first.replica).toBe(REPLICA_ONE);
    expect(second.replica).toBe(REPLICA_ONE);
    const replicaPath = path.resolve('/repo', '.git', 'warp', 'replica-id');
    expect(files.get(replicaPath)?.trim()).toBe(REPLICA_ONE);
    expect([...files.keys()]).toEqual([replicaPath]);

    // Trailing space in $GIT_DIR is preserved (only trailing newline stripped), including Buffer collect output.
    const { fs: spaceFs, files: spaceFiles } = memoryFs();
    const spaceAdapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing(Buffer.from('/repo/bare space \r\n', 'utf8'), Promise.resolve({ code: 0 })),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: spaceFs,
    });
    await spaceAdapter.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false });
    expect(spaceFiles.has('/repo/bare space /warp/replica-id')).toBe(true);

    // Stream without `finished` succeeds; empty output, non-zero exit code, no exit code, and stream throw fail closed.
    const noFinished = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: memoryFs().fs,
    });
    expect((await noFinished.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false })).replica).toBe(REPLICA_ONE);

    for (const plumbing of [
      fakePlumbing(''),
      fakePlumbing('.git', Promise.resolve({ code: 128, stderr: 'fatal' })),
      fakePlumbing('.git', Promise.resolve({ code: null, stderr: '' })),
      fakePlumbing(new Error('not a git repo')),
    ]) {
      const bad = new GitReplicaIdentityAdapter({
        plumbing,
        cwd: '/repo',
        history: fakeHistory(),
        random: fixedRandom([new Uint8Array(16).fill(0x11)]),
        fs,
      });
      await expect(bad.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false }))
        .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });
    }
  });

  it('publishes replica-id atomically via fs.link, handles EEXIST winner read, and fails cleanly on link or read faults', async () => {
    const replicaPath = path.resolve('/repo', '.git', 'warp', 'replica-id');
    const { fs, files } = memoryFs();
    let winnerInjected = false;
    const racingFs: ReplicaStorageFs = {
      ...fs,
      link: async (existingPath, newPath) => {
        if (!winnerInjected) {
          winnerInjected = true;
          files.set(replicaPath, `${REPLICA_TWO}\n`);
        }
        await fs.link(existingPath, newPath);
      },
    };
    const adapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: racingFs,
    });
    const resolved = await adapter.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false });
    expect(resolved.replica).toBe(REPLICA_TWO);
    expect([...files.keys()]).toEqual([replicaPath]);

    const { fs: failLinkBase, files: failLinkFiles } = memoryFs();
    const failLink = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: { ...failLinkBase, link: async () => { throw new Error('link failed without errno code'); } },
    });
    await expect(failLink.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });
    expect([...failLinkFiles.keys()]).toEqual([]);

    const corruptWinner = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: {
        ...memoryFs().fs,
        link: async () => { throw errnoError('EEXIST', 'race'); },
        readFile: async (target) => {
          if (target === replicaPath && winnerInjected) {
            winnerInjected = false;
            throw errnoError('ENOENT', 'first probe');
          }
          return 'bad-winner-id\n';
        },
      },
    });
    await expect(corruptWinner.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });

    let firstMissing = true;
    const unreadableWinner = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: {
        ...memoryFs().fs,
        link: async () => { throw errnoError('EEXIST', 'race'); },
        readFile: async () => {
          if (firstMissing) {
            firstMissing = false;
            throw errnoError('ENOENT', 'first probe');
          }
          throw errnoError('EACCES', 'denied');
        },
      },
    });
    await expect(unreadableWinner.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });
  });

  it('serializes overlapping recordPublishedTip updates via per-tip lockfile and handles lock contention or errors', async () => {
    const gitDir = path.resolve('/repo', '.git');
    const writer = `james--${REPLICA_ONE}`;
    const tipPath = tipKeyPath(gitDir, 'tasks', writer);
    const lockPath = `${tipPath}.lock`;
    const tipA = 'a'.repeat(40);
    const tipB = 'b'.repeat(40);

    // Descendant (tipB) acquires lock and pauses inside rename while ancestor (tipA) waits on EEXIST; tipB wins!
    const { fs: baseFs, files } = memoryFs();
    const renameGate: { release: () => void } = { release: () => {} };
    const enteredGate: { notify: () => void } = { notify: () => {} };
    const contendedGate: { notify: () => void } = { notify: () => {} };
    const renameEntered = new Promise<void>((resolve) => { enteredGate.notify = resolve; });
    const lockContended = new Promise<void>((resolve) => { contendedGate.notify = resolve; });
    const pauseOnce = { active: true };
    const serializedFs: ReplicaStorageFs = {
      ...baseFs,
      open: async (target, flags) => {
        if (target === lockPath && files.has(lockPath)) {
          contendedGate.notify();
        }
        return await baseFs.open(target, flags);
      },
      rename: async (oldPath, newPath) => {
        if (pauseOnce.active && newPath === tipPath) {
          pauseOnce.active = false;
          enteredGate.notify();
          await new Promise<void>((done) => { renameGate.release = done; });
        }
        await baseFs.rename(oldPath, newPath);
      },
    };
    const adapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory({ isAncestor: async (anc, desc) => anc === tipA && desc === tipB }),
      random: fixedRandom([new Uint8Array(8).fill(0xaa), new Uint8Array(8).fill(0xbb)]),
      fs: serializedFs,
    });
    const firstWrite = adapter.recordPublishedTip({ graph: 'tasks', writer, tipSha: tipB });
    await renameEntered;
    const staleWrite = adapter.recordPublishedTip({ graph: 'tasks', writer, tipSha: tipA });
    await lockContended;
    renameGate.release();
    await Promise.all([firstWrite, staleWrite]);
    expect(files.get(tipPath)?.trim()).toBe(tipB);
    expect(files.has(lockPath)).toBe(false);

    // Persistent lockfile triggers bounded timeout; non-EEXIST lock failure fails closed immediately.
    const { fs: lockedFs } = memoryFs(new Map([[lockPath, '999\n']]));
    const lockedAdapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(8).fill(0xcc)]),
      fs: lockedFs,
    });
    await expect(lockedAdapter.recordPublishedTip({ graph: 'tasks', writer, tipSha: tipB }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });

    const lockErrorAdapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(8).fill(0xdd)]),
      fs: { ...memoryFs().fs, open: async () => { throw errnoError('EACCES', 'ro'); } },
    });
    await expect(lockErrorAdapter.recordPublishedTip({ graph: 'tasks', writer, tipSha: tipB }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });
  });

  it('rejects corrupt replica files, storage permission errors, and failed atomic renames cleanly', async () => {
    const replicaPath = path.resolve('/repo', '.git', 'warp', 'replica-id');
    const { fs } = memoryFs(new Map([[replicaPath, 'not-32-hex\n']]));
    const corrupt = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs,
    });
    await expect(corrupt.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });

    const nonEnoentRead = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: { ...fs, readFile: async () => { throw errnoError('EACCES', 'denied'); } },
    });
    await expect(nonEnoentRead.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });

    const openDenied = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: { ...memoryFs().fs, open: async () => { throw new Error('open failed without errno code'); } },
    });
    await expect(openDenied.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });

    const mkdirDenied = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: { ...memoryFs().fs, mkdir: async () => { throw errnoError('EACCES', 'ro'); } },
    });
    await expect(mkdirDenied.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });

    const renameFails = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: {
        ...memoryFs().fs,
        rename: async () => { throw new Error('rename failed'); },
        unlink: async () => { throw new Error('unlink failed'); },
      },
    });
    await expect(renameFails.recordPublishedTip({ graph: 'tasks', writer: `james--${REPLICA_ONE}`, tipSha: 'a'.repeat(40) }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });
  });

  it('rejects corrupt tip files, matches slash-containing remote names without false positives, and handles rotation collisions', async () => {
    const gitDir = path.resolve('/repo', '.git');
    const replicaPath = path.resolve(gitDir, 'warp', 'replica-id');
    const aliceWriter = `alice--${REPLICA_ONE}`;
    const tipA = 'a'.repeat(40);
    const tipB = 'b'.repeat(40);

    const { fs: corruptTipFs } = memoryFs(new Map([
      [replicaPath, `${REPLICA_ONE}\n`],
      [tipKeyPath(gitDir, 'tasks', aliceWriter), 'not-a-sha\n'],
    ]));
    const corruptTipAdapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory({
        readRefTargets: async (prefix) => (
          prefix === 'refs/warp/tasks/writers/'
            ? new Map([[`refs/warp/tasks/writers/${aliceWriter}`, tipA]])
            : new Map()
        ),
      }),
      random: fixedRandom([new Uint8Array(16).fill(0x22)]),
      fs: corruptTipFs,
    });
    await expect(corruptTipAdapter.resolveForWrite({ graph: 'tasks', actor: 'bob', fenceDivergence: true }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });

    // Multi-segment remote name (`team/origin`) matches both `/warp/<graph>/writers/` and bare `/<graph>/writers/`, while `/warp/other/tasks/writers/` does NOT false-match `tasks`.
    const { fs: noFalsePositiveFs } = memoryFs(new Map([[replicaPath, `${REPLICA_ONE}\n`]]));
    const noFalsePositive = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory({
        readRefTargets: async (prefix) => (
          prefix === 'refs/remotes/'
            ? new Map([
              ['refs/heads/main', tipA],
              ['refs/remotes/broken', tipA],
              [`refs/remotes/origin/warp/other/tasks/writers/${aliceWriter}`, tipB],
              ['refs/remotes/team/origin/tasks/writers/nested/bad', tipB],
              [`refs/remotes/team/origin/tasks/writers/alice--${REPLICA_TWO}`, tipB],
            ])
            : new Map()
        ),
      }),
      random: fixedRandom([new Uint8Array(16).fill(0x22)]),
      fs: noFalsePositiveFs,
    });
    expect((await noFalsePositive.resolveForWrite({ graph: 'tasks', actor: 'bob', fenceDivergence: true })).replica)
      .toBe(REPLICA_ONE);

    for (const remoteRef of [
      `refs/remotes/team/origin/warp/tasks/writers/${aliceWriter}`,
      `refs/remotes/team/origin/tasks/writers/${aliceWriter}`,
    ]) {
      const { fs: remoteFs } = memoryFs(new Map([[replicaPath, `${REPLICA_ONE}\n`]]));
      const remoteAdapter = new GitReplicaIdentityAdapter({
        plumbing: fakePlumbing('.git'),
        cwd: '/repo',
        history: fakeHistory({
          readRefTargets: async (prefix) => (prefix === 'refs/remotes/' ? new Map([[remoteRef, tipB]]) : new Map()),
        }),
        random: fixedRandom([new Uint8Array(16).fill(0x11), new Uint8Array(16).fill(0x22), new Uint8Array(8).fill(0x33)]),
        fs: remoteFs,
      });
      const rotated = await remoteAdapter.resolveForWrite({ graph: 'tasks', actor: 'bob', fenceDivergence: true });
      expect(rotated.replica).toBe(REPLICA_TWO);
    }

    const { fs: stuckFs } = memoryFs(new Map([[replicaPath, `${REPLICA_ONE}\n`]]));
    const stuckAdapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory({
        readRefTargets: async (prefix) => (
          prefix === 'refs/warp/tasks/writers/'
            ? new Map([[`refs/warp/tasks/writers/${aliceWriter}`, tipA]])
            : new Map()
        ),
      }),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: stuckFs,
    });
    await expect(stuckAdapter.resolveForWrite({ graph: 'tasks', actor: 'bob', fenceDivergence: true }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });

    const { fs: tipFs, files: tipFiles } = memoryFs(new Map([[replicaPath, `${REPLICA_ONE}\n`]]));
    const tipAdapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory({
        readRefTargets: async (prefix) => (
          prefix === 'refs/warp/tasks/writers/'
            ? new Map([[`refs/warp/tasks/writers/${aliceWriter}`, tipB]])
            : new Map([
              [`refs/remotes/origin/warp/tasks/writers/${aliceWriter}`, tipB],
              [`refs/remotes/upstream/tasks/writers/${aliceWriter}`, tipA],
            ])
        ),
        isAncestor: async (anc, desc) => anc === tipA && desc === tipB,
      }),
      random: fixedRandom([new Uint8Array(16).fill(0x22)]),
      fs: tipFs,
    });
    await tipAdapter.recordPublishedTip({ graph: 'tasks', writer: aliceWriter, tipSha: tipB });
    await tipAdapter.recordPublishedTip({ graph: 'tasks', writer: aliceWriter, tipSha: tipB });
    await tipAdapter.recordPublishedTip({ graph: 'tasks', writer: aliceWriter, tipSha: tipA });
    expect(tipFiles.get(tipKeyPath(gitDir, 'tasks', aliceWriter))?.trim()).toBe(tipB);
    expect((await tipAdapter.resolveForWrite({ graph: 'tasks', actor: 'alice', fenceDivergence: true })).replica).toBe(REPLICA_ONE);

    for (const thrown of ['string-failure', 42]) {
      const badPlumbing: GitPlumbing = {
        ...fakePlumbing('.git'),
        executeStream: async () => { throw thrown; },
      };
      const failing = new GitReplicaIdentityAdapter({
        plumbing: badPlumbing,
        cwd: '/repo',
        history: fakeHistory(),
        random: fixedRandom([new Uint8Array(16).fill(0x11)]),
        fs: tipFs,
      });
      await expect(failing.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false }))
        .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });
    }

    const tempDir = await mkdtemp(path.join(tmpdir(), 'warp-replica-fs-'));
    try {
      const realAdapter = new GitReplicaIdentityAdapter({
        plumbing: fakePlumbing(tempDir),
        cwd: tempDir,
        history: fakeHistory({
          readRefTargets: async (prefix) => {
            if (prefix === 'refs/warp/tasks/writers/') {
              await rm(path.join(tempDir, 'warp', 'replica-id'), { force: true });
              await mkdir(path.join(tempDir, 'warp', 'replica-id'), { recursive: true });
              return new Map([[`refs/warp/tasks/writers/${aliceWriter}`, tipA]]);
            }
            return new Map();
          },
        }),
        random: fixedRandom([
          new Uint8Array(16).fill(0x11),
          new Uint8Array(8).fill(0xaa),
          new Uint8Array(16).fill(0x22),
          new Uint8Array(8).fill(0xbb),
        ]),
      });
      await expect(realAdapter.resolveForWrite({ graph: 'tasks', actor: 'alice', fenceDivergence: true }))
        .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Warp replicaIsolation unit composition, F-1 best-effort tip record, F-2 legacy & pre-rotation recovery (#1452)', () => {
  it('wires replica isolation, survives tip-record failure, recovers legacy + pre-rotation attempts, and handles unpublished replica receipts', async () => {
    const repo = await fixture.repository();

    // Seed one pre-upgrade legacy write under bare writer ID 'alice' (replicaIsolation: false).
    const legacyWarp = await fixture.open(repo, { clock: () => 1_000 });
    expect(await legacyWarp.as('alice').execute(intent.node.add({ subject: 'task:legacy' }))).toBeInstanceOf(RetainedWriteReceipt);
    const legacyAttempts = await legacyWarp.as('alice').attempts();
    const legacyAttempt = Array.isArray(legacyAttempts) ? (legacyAttempts[0] ?? '') : '';
    expect(legacyAttempt).toMatch(/^[0-9a-f]{32}$/u);

    const logger = new RecordingLogger();
    const warp = await fixture.open(repo, { clock: () => 1_000 }, new fixture.TestAccess(['mallory']), { replicaIsolation: true, logger });
    const replicaPath = path.join(repo, '.git', 'warp', 'replica-id');

    // attempts() and reconcile() recover the legacy attempt WITHOUT creating replica-id!
    const alice = warp.as('alice');
    expect(alice.actor).toBe('alice');
    expect(await alice.attempts()).toEqual([legacyAttempt]);
    const recLegacy = await alice.reconcile(legacyAttempt);
    expect(recLegacy).toBeInstanceOf(RetainedWriteReceipt);
    expect(recLegacy?.writer).toBe('alice');
    expect(recLegacy?.actor).toBe('alice');
    expect(recLegacy?.replica).toBeNull();
    expect(recLegacy?.writerIdentity).toBeNull();
    expect(await alice.reconcile('0'.repeat(32))).toBeNull();
    await expect(readFile(replicaPath, 'utf8')).rejects.toThrow();

    // Post-publication recordPublishedTip failure must NOT discard RetainedWriteReceipt.
    const tipSpy = vi.spyOn(GitReplicaIdentityAdapter.prototype, 'recordPublishedTip')
      .mockRejectedValueOnce(new WarpError('disk full', REPLICA_ID_STORAGE_ERROR_CODE))
      .mockRejectedValueOnce(new Error('non-warp disk error'));
    const first = await alice.execute(intent.node.add({ subject: 'task:f1-a' }));
    expect(first).toBeInstanceOf(RetainedWriteReceipt);
    expect(first.actor).toBe('alice');
    const firstReplica = first.replica ?? '';
    expect(firstReplica).toMatch(/^[0-9a-f]{32}$/u);
    expect(first.writer).toBe(`alice--${firstReplica}`);
    expect(logger.warnings).toHaveLength(1);

    // Second write rotates replica to R2 and still returns receipt when tip record throws non-WarpError.
    const second = await alice.execute(intent.node.add({ subject: 'task:f1-b' }));
    expect(second).toBeInstanceOf(RetainedWriteReceipt);
    const secondReplica = second.replica ?? '';
    expect(secondReplica).toMatch(/^[0-9a-f]{32}$/u);
    expect(secondReplica).not.toBe(firstReplica);
    expect(logger.warnings).toHaveLength(2);
    tipSpy.mockRestore();

    // Another actor writes under R2; cross-actor isolation holds.
    const bob = warp.as('Bob Jones');
    expect(await bob.execute(intent.node.add({ subject: 'task:bob-1' }))).toBeInstanceOf(RetainedWriteReceipt);

    // Alice's attempts() lists legacy + pre-rotation (R1) + post-rotation (R2) attempts, excluding Bob.
    const aliceAttempts = await alice.attempts();
    expect(Array.isArray(aliceAttempts)).toBe(true);
    expect(aliceAttempts).toHaveLength(3);
    const [, firstAttempt = '', secondAttempt = ''] = Array.isArray(aliceAttempts) ? aliceAttempts : [];

    expect((await alice.reconcile(firstAttempt))?.replica).toBe(firstReplica);
    expect((await alice.reconcile(secondAttempt))?.replica).toBe(secondReplica);
    expect(await bob.reconcile(firstAttempt)).toBeNull();
    expect(await alice.stage('unit stage payload')).not.toBeInstanceOf(WarpAccessDenied);

    // Unpublished write under replicaIsolation (writers limit = 1) attaches replica metadata without recording a tip.
    const cappedRepo = await fixture.repository();
    const cappedWarp = await fixture.open(cappedRepo, { clock: () => 1_000, writers: 1 }, new fixture.TestAccess(), { replicaIsolation: true });
    expect(await cappedWarp.as('alice').execute(intent.node.add({ subject: 'task:ok' }))).toBeInstanceOf(RetainedWriteReceipt);
    const refused = await cappedWarp.as('bob').execute(intent.node.add({ subject: 'task:over-limit' }));
    expect(refused).toBeInstanceOf(UnpublishedWriteReceipt);
    expect(refused.actor).toBe('bob');
    expect(refused.replica).toMatch(/^[0-9a-f]{32}$/u);
    expect(refused.writerIdentity?.actor).toBe('bob');
  });
});

describe('WriteReceiptIdentity helpers and WarpOpenOptions replicaIsolation (#1452)', () => {
  it('validates WarpOpenOptions replicaIsolation boolean option', () => {
    expect(readWarpOpenOptions({})).toEqual({ logger: undefined, replicaIsolation: false });
    expect(readWarpOpenOptions({ replicaIsolation: true })).toEqual({ logger: undefined, replicaIsolation: true });
    expect(readWarpOpenOptions({ replicaIsolation: false })).toEqual({ logger: undefined, replicaIsolation: false });
    expect(() => Reflect.apply(readWarpOpenOptions, undefined, [{ replicaIsolation: 'yes' }]))
      .toThrow(expect.objectContaining({ code: 'E_WARP_OPEN_OPTIONS' }));
    expect(() => Reflect.apply(readWarpOpenOptions, undefined, [null]))
      .toThrow(expect.objectContaining({ code: 'E_WARP_OPEN_OPTIONS' }));
    expect(() => Reflect.apply(readWarpOpenOptions, undefined, [{ logger: {} }]))
      .toThrow(expect.objectContaining({ code: 'E_WARP_OPEN_LOGGER' }));
  });

  it('resolves defaults, extracts published tips, and attaches replica identity across all receipt variants', () => {
    const id = ReplicaIdentity.create('Alice Smith', REPLICA_ONE);
    expect(resolveWriteReceiptIdentity({ writer: id.writer, writerIdentity: id })).toEqual({
      actor: 'Alice Smith',
      replica: REPLICA_ONE,
      writerIdentity: id,
    });
    expect(resolveWriteReceiptIdentity({ writer: 'alice' })).toEqual({
      actor: 'alice',
      replica: null,
      writerIdentity: null,
    });

    const retained = new RetainedWriteReceipt({ graph: 'tasks', writer: id.writer, outcome: ADMISSION, occurrences: [], publication: PUB, coordinate: COORD });
    const unretained = new UnretainedWriteReceipt({ graph: 'tasks', writer: id.writer, outcome: ADMISSION, occurrences: [], publication: PUB, retention: 'evidence-too-large', attempt: null });
    const unpublished = new UnpublishedWriteReceipt({ graph: 'tasks', writer: id.writer, cause: 'stale-predecessor' });
    const indetPublished = new IndeterminateWriteReceipt({ graph: 'tasks', writer: id.writer, attempt: 'a'.repeat(32), requirement: 'settlement-unresolved', publication: PUB });
    const indetUnknown = new IndeterminateWriteReceipt({ graph: 'tasks', writer: id.writer, attempt: 'b'.repeat(32), requirement: 'publication-unresolved', publication: null });

    expect(publishedTipOfReceipt(retained)).toBe(PUB.toString());
    expect(publishedTipOfReceipt(unretained)).toBe(PUB.toString());
    expect(publishedTipOfReceipt(unpublished)).toBeNull();
    expect(publishedTipOfReceipt(indetPublished)).toBe(PUB.toString());
    expect(publishedTipOfReceipt(indetUnknown)).toBeNull();

    for (const receipt of [retained, unretained, unpublished, indetPublished, indetUnknown]) {
      const wrapped = attachReplicaIdentityToReceipt(receipt, id);
      expect(wrapped.actor).toBe('Alice Smith');
      expect(wrapped.replica).toBe(REPLICA_ONE);
      expect(wrapped.writerIdentity).toBe(id);
      expect(wrapped.writer).toBe(id.writer);
      expect(Object.isFrozen(wrapped)).toBe(true);
    }
  });
});
