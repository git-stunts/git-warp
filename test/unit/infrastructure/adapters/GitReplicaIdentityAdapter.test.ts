import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { intent } from '../../../../advanced.ts';
import { WarpAccessDenied } from '../../../../index.ts';
import * as fixture from '../../../helpers/WarpWriteFixture.ts';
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
    readRef: async () => null,
    readRefTargets: async () => new Map<string, string>(),
    isAncestor: async () => false,
    ...overrides,
  };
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
    expect(files.get(path.resolve('/repo', '.git', 'warp', 'replica-id'))?.trim()).toBe(REPLICA_ONE);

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

  it('handles concurrent EEXIST creation with delayed visibility and fails cleanly if empty or unreadable', async () => {
    const replicaPath = path.resolve('/repo', '.git', 'warp', 'replica-id');
    let readCount = 0;
    const { fs } = memoryFs();
    const racingFs: ReplicaStorageFs = {
      ...fs,
      open: async () => { throw errnoError('EEXIST', 'race'); },
      readFile: async (target) => {
        if (target !== replicaPath) {
          throw errnoError('ENOENT', 'missing');
        }
        readCount += 1;
        if (readCount === 1) {
          throw errnoError('ENOENT', 'not created yet');
        }
        if (readCount === 2) {
          return '';
        }
        return `${REPLICA_TWO}\n`;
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

    const emptyFs: ReplicaStorageFs = {
      ...fs,
      readFile: async () => '   ',
    };
    const emptyReader = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: emptyFs,
    });
    await expect(emptyReader.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });

    const unreadableWinnerFs: ReplicaStorageFs = {
      ...fs,
      open: async () => { throw errnoError('EEXIST', 'race'); },
      readFile: async () => {
        if (readCount < 10) {
          readCount = 10;
          throw errnoError('ENOENT', 'missing first');
        }
        throw errnoError('EACCES', 'denied');
      },
    };
    const unreadableWinner = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory(),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: unreadableWinnerFs,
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

  it('rejects corrupt published-tips.json shapes and handles remote ref matching and rotation collisions', async () => {
    const replicaPath = path.resolve('/repo', '.git', 'warp', 'replica-id');
    const tipsPath = path.resolve('/repo', '.git', 'warp', 'published-tips.json');
    const writer = `james--${REPLICA_ONE}`;

    for (const badJson of ['{bad', '[]', '{"tasks":[]}', '{"tasks":{"w":""}}']) {
      const { fs } = memoryFs(new Map([[replicaPath, `${REPLICA_ONE}\n`], [tipsPath, badJson]]));
      const adapter = new GitReplicaIdentityAdapter({
        plumbing: fakePlumbing('.git'),
        cwd: '/repo',
        history: fakeHistory(),
        random: fixedRandom([new Uint8Array(16).fill(0x22)]),
        fs,
      });
      await expect(adapter.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: true }))
        .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });
    }

    // Remote ref without /warp/ prefix (refs/remotes/origin/tasks/writers/<writer>) with currentTip === null triggers rotation.
    const { fs: remoteFs } = memoryFs(new Map([[replicaPath, `${REPLICA_ONE}\n`]]));
    const remoteAdapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory({
        readRef: async () => null,
        readRefTargets: async () => new Map([
          ['refs/heads/main', 'a'.repeat(40)],
          ['refs/remotes/broken', 'b'.repeat(40)],
          [`refs/remotes/origin/other/writers/${writer}`, 'c'.repeat(40)],
          [`refs/remotes/origin/tasks/writers/${writer}`, 'd'.repeat(40)],
        ]),
      }),
      random: fixedRandom([new Uint8Array(16).fill(0x11), new Uint8Array(16).fill(0x22)]),
      fs: remoteFs,
    });
    const rotated = await remoteAdapter.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: true });
    expect(rotated.replica).toBe(REPLICA_TWO);

    // Exhausted rotation draws when RandomPort keeps returning the same replica ID fails closed.
    const { fs: stuckFs } = memoryFs(new Map([[replicaPath, `${REPLICA_ONE}\n`]]));
    const stuckAdapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory({ readRef: async () => 'e'.repeat(40) }),
      random: fixedRandom([new Uint8Array(16).fill(0x11)]),
      fs: stuckFs,
    });
    await expect(stuckAdapter.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: true }))
      .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });
  });

  it('keeps replica ID when remote tip matches or is an ancestor, records tips, handles non-Error causes, and cleans up failed real-FS renames', async () => {
    const replicaPath = path.resolve('/repo', '.git', 'warp', 'replica-id');
    const writer = `james--${REPLICA_ONE}`;
    const tipA = 'a'.repeat(40);
    const tipB = 'b'.repeat(40);

    const { fs } = memoryFs(new Map([[replicaPath, `${REPLICA_ONE}\n`]]));
    const adapter = new GitReplicaIdentityAdapter({
      plumbing: fakePlumbing('.git'),
      cwd: '/repo',
      history: fakeHistory({
        readRef: async () => tipB,
        readRefTargets: async () => new Map([
          [`refs/remotes/origin/warp/tasks/writers/${writer}`, tipB],
          [`refs/remotes/upstream/tasks/writers/${writer}`, tipA],
        ]),
        isAncestor: async (anc, desc) => anc === tipA && desc === tipB,
      }),
      random: fixedRandom([new Uint8Array(16).fill(0x22)]),
      fs,
    });
    await adapter.recordPublishedTip({ graph: 'tasks', writer, tipSha: tipB });
    const kept = await adapter.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: true });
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
        fs,
      });
      await expect(failing.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: false }))
        .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });
    }

    // Real filesystem DEFAULT_FS.unlink runs when rename onto a directory fails during rotation.
    const tempDir = await mkdtemp(path.join(tmpdir(), 'warp-replica-fs-'));
    try {
      const realAdapter = new GitReplicaIdentityAdapter({
        plumbing: fakePlumbing(tempDir),
        cwd: tempDir,
        history: fakeHistory({
          readRef: async () => {
            await rm(path.join(tempDir, 'warp', 'replica-id'), { force: true });
            await mkdir(path.join(tempDir, 'warp', 'replica-id'), { recursive: true });
            return tipA;
          },
        }),
        random: fixedRandom([new Uint8Array(16).fill(0x11), new Uint8Array(16).fill(0x22)]),
      });
      await expect(realAdapter.resolveForWrite({ graph: 'tasks', actor: 'james', fenceDivergence: true }))
        .rejects.toMatchObject({ code: REPLICA_ID_STORAGE_ERROR_CODE });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

afterEach(async () => {
  await fixture.disposeWarpFixtures();
});

describe('Warp replicaIsolation unit composition (#1452)', () => {
  it('wires replica isolation through Warp.open, ConeWriteExecutor, attempts, reconcile, and stage', async () => {
    const repo = await fixture.repository();
    const warp = await fixture.open(repo, { clock: () => 1_000 }, new fixture.TestAccess(['mallory']), { replicaIsolation: true });

    const authored = warp.as('Alice Smith');
    expect(authored.actor).toBe('Alice Smith');
    const receipt = await authored.execute(intent.node.add({ subject: 'task:unit-1' }));
    expect(receipt).toBeInstanceOf(RetainedWriteReceipt);
    expect(receipt.actor).toBe('Alice Smith');
    expect(receipt.replica).toMatch(/^[0-9a-f]{32}$/u);
    expect(receipt.writer).toBe(`_41lice_20_53mith--${receipt.replica ?? ''}`);

    const listed = await authored.attempts();
    expect(Array.isArray(listed)).toBe(true);
    const attempt = Array.isArray(listed) ? listed[0] : '';
    const reconciled = await authored.reconcile(attempt ?? '');
    expect(reconciled).toBeInstanceOf(RetainedWriteReceipt);
    expect(reconciled?.actor).toBe('Alice Smith');
    expect(await authored.reconcile('0'.repeat(32))).toBeNull();
    expect(await authored.stage('unit stage payload')).not.toBeInstanceOf(WarpAccessDenied);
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
