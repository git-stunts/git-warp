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
import WarpError from '../../../../src/domain/errors/WarpError.ts';
import GitReplicaIdentityAdapter, {
  REPLICA_ID_STORAGE_ERROR_CODE,
  type ExclusiveWriteHandle,
  type ReplicaDivergenceHistory,
  type ReplicaStorageFs,
} from '../../../../src/infrastructure/adapters/GitReplicaIdentityAdapter.ts';
import type { GitPlumbing } from '../../../../src/infrastructure/adapters/gitErrorClassification.ts';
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

function fakePlumbing(gitDir: string | Error): GitPlumbing {
  return {
    emptyTree: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
    execute: async () => {
      if (gitDir instanceof Error) {
        throw gitDir;
      }
      return `${gitDir}\n`;
    },
    executeStream: () => {
      throw new WarpError('unused', 'E_UNUSED');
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

describe('GitReplicaIdentityAdapter unit coverage (#1452)', () => {
  it('resolves relative $GIT_DIR, caches it, and handles empty or failing rev-parse', async () => {
    const { fs, files } = memoryFs();
    const adapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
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

    const emptyAdapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('   '),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs,
    });
    await expect(emptyAdapter.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });

    const failingAdapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing(new Error('not a git repo')),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs,
    });
    await expect(failingAdapter.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });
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

    // Non-EEXIST link failure (including error without errno code) fails closed and cleans up temp file.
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

    // EEXIST followed by corrupt winner content fails closed.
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

    // EEXIST followed by unreadable winner file fails closed.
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

  it('rejects corrupt tip files, detects cross-actor remote divergence, guards against tip regression, and handles rotation collisions', async () => {
    const gitDir = path.resolve('/repo', '.git');
    const replicaPath = path.resolve(gitDir, 'warp', 'replica-id');
    const aliceWriter = `alice--${REPLICA_ONE}`;
    const tipA = 'a'.repeat(40);
    const tipB = 'b'.repeat(40);

    // Corrupt tip file fails closed with E_REPLICA_ID_STORAGE.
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

    // Cross-actor remote ref without /warp/ prefix (refs/remotes/origin/tasks/writers/alice--R1) triggers rotation when bob writes!
    const { fs: remoteFs } = memoryFs(new Map([[replicaPath, `${REPLICA_ONE}\n`]]));
    const remoteAdapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory({
        readRefTargets: async (prefix) => (
          prefix === 'refs/remotes/'
            ? new Map([
              ['refs/heads/main', tipA],
              ['refs/remotes/broken', tipA],
              ['refs/remotes/origin/tasks/writers/nested/bad', tipA],
              [`refs/remotes/origin/other/writers/${aliceWriter}`, tipA],
              [`refs/remotes/origin/tasks/writers/alice--${REPLICA_TWO}`, tipA],
              [`refs/remotes/origin/tasks/writers/${aliceWriter}`, tipB],
            ])
            : new Map()
        ),
      }),
      random: fixedRandom([new Uint8Array(16).fill(0x11), new Uint8Array(16).fill(0x22), new Uint8Array(8).fill(0x33)]),
      fs: remoteFs,
    });
    const rotated = await remoteAdapter.resolveForWrite({ graph: 'tasks', actor: 'bob', fenceDivergence: true });
    expect(rotated.replica).toBe(REPLICA_TWO);
    expect(rotated.writer).toBe(`bob--${REPLICA_TWO}`);

    // Exhausted rotation draws when RandomPort keeps returning the same replica ID fails closed.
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

    // Non-regression guard: recording same tip or older ancestor never overwrites newer tip.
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
    const kept = await tipAdapter.resolveForWrite({ graph: 'tasks', actor: 'alice', fenceDivergence: true });
    expect(kept.replica).toBe(REPLICA_ONE);

    // Non-Error string and non-string causes format safely without [object Object].
    for (const thrown of ['string-failure', 42]) {
      const badPlumbing: GitPlumbing = {
        ...fakePlumbing('.git'),
        execute: async () => { throw thrown; },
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

    // Real filesystem DEFAULT_FS.link + DEFAULT_FS.unlink execute when rename onto a directory fails during rotation.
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

describe('Warp replicaIsolation unit composition, F-1 best-effort tip record, and F-2 pre-rotation recovery (#1452)', () => {
  it('wires replica isolation through Warp.open, does not create replica-id on attempts/reconcile, survives tip-record failure, and recovers pre-rotation attempts', async () => {
    const repo = await fixture.repository();
    const logger = new RecordingLogger();
    const warp = await fixture.open(repo, { clock: () => 1_000 }, new fixture.TestAccess(['mallory']), { replicaIsolation: true, logger });
    const replicaPath = path.join(repo, '.git', 'warp', 'replica-id');

    // F-2: attempts() and reconcile() before any write must NOT lazily create replica-id.
    const alice = warp.as('Alice Smith');
    expect(alice.actor).toBe('Alice Smith');
    expect(await alice.attempts()).toEqual([]);
    expect(await alice.reconcile('0'.repeat(32))).toBeNull();
    await expect(readFile(replicaPath, 'utf8')).rejects.toThrow();

    // F-1: post-publication recordPublishedTip failure must NOT discard RetainedWriteReceipt.
    const tipSpy = vi.spyOn(GitReplicaIdentityAdapter.prototype, 'recordPublishedTip')
      .mockRejectedValueOnce(new WarpError('disk full', REPLICA_ID_STORAGE_ERROR_CODE))
      .mockRejectedValueOnce(new Error('non-warp disk error'));
    const first = await alice.execute(intent.node.add({ subject: 'task:f1-a' }));
    expect(first).toBeInstanceOf(RetainedWriteReceipt);
    expect(first.actor).toBe('Alice Smith');
    expect(first.replica).toMatch(/^[0-9a-f]{32}$/u);
    const firstReplica = first.replica ?? '';
    expect(first.writer).toBe(`_41lice_20_53mith--${firstReplica}`);
    expect(logger.warnings).toHaveLength(1);

    // Second write sees missing tip file (Signal A) -> rotates replica to R2, and still returns receipt when tip record throws non-WarpError!
    const second = await alice.execute(intent.node.add({ subject: 'task:f1-b' }));
    expect(second).toBeInstanceOf(RetainedWriteReceipt);
    expect(second.replica).toMatch(/^[0-9a-f]{32}$/u);
    expect(second.replica).not.toBe(firstReplica);
    const secondReplica = second.replica ?? '';
    expect(logger.warnings).toHaveLength(2);
    tipSpy.mockRestore();

    // Another actor writes under R2; cross-actor isolation must hold.
    const bob = warp.as('Bob Jones');
    const bobWrite = await bob.execute(intent.node.add({ subject: 'task:bob-1' }));
    expect(bobWrite).toBeInstanceOf(RetainedWriteReceipt);

    // F-2: Alice's attempts() lists BOTH pre-rotation (R1) and post-rotation (R2) attempts, excluding Bob.
    const aliceAttempts = await alice.attempts();
    expect(Array.isArray(aliceAttempts)).toBe(true);
    expect(aliceAttempts).toHaveLength(2);
    const [firstAttempt = '', secondAttempt = ''] = Array.isArray(aliceAttempts) ? aliceAttempts : [];

    // Reconciling pre-rotation attempt returns its OWN original R1 identity, NOT R2!
    const recFirst = await alice.reconcile(firstAttempt);
    expect(recFirst).toBeInstanceOf(RetainedWriteReceipt);
    expect(recFirst?.actor).toBe('Alice Smith');
    expect(recFirst?.replica).toBe(firstReplica);
    expect(recFirst?.writer).toBe(`_41lice_20_53mith--${firstReplica}`);
    expect(recFirst?.writerIdentity?.replica).toBe(firstReplica);

    const recSecond = await alice.reconcile(secondAttempt);
    expect(recSecond).toBeInstanceOf(RetainedWriteReceipt);
    expect(recSecond?.replica).toBe(secondReplica);
    expect(recSecond?.writer).toBe(`_41lice_20_53mith--${secondReplica}`);

    // Cross-actor reconcile returns null; stage resolves cleanly.
    expect(await bob.reconcile(firstAttempt)).toBeNull();
    expect(await alice.stage('unit stage payload')).not.toBeInstanceOf(WarpAccessDenied);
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
