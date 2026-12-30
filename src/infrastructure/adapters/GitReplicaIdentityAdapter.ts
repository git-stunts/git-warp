import { createHash } from 'node:crypto';
import { link, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import ReplicaIdentity, { REPLICA_ID_ENTROPY_BYTES } from '../../domain/api/ReplicaIdentity.ts';
import ShallowHistoryError from '../../domain/errors/ShallowHistoryError.ts';
import WarpError from '../../domain/errors/WarpError.ts';
import { drawEntropy } from '../../domain/utils/EntropyDraw.ts';
import { buildWritersPrefix, parseWriterIdFromRef } from '../../domain/utils/RefLayout.ts';
import { hexEncode, textDecode } from '../../domain/utils/bytes.ts';
import type RandomPort from '../../ports/RandomPort.ts';
import type ReplicaIdentityPort from '../../ports/ReplicaIdentityPort.ts';
import type {
  RecordPublishedTipOptions,
  ResolveReplicaIdentityOptions,
} from '../../ports/ReplicaIdentityPort.ts';
import type { CollectableStream, GitPlumbing } from './gitErrorClassification.ts';

/** Error code raised when clone-local replica storage under `$GIT_DIR/warp/` cannot be read or written. */
export const REPLICA_ID_STORAGE_ERROR_CODE = 'E_REPLICA_ID_STORAGE';

const WARP_SUBDIR = 'warp';
const PUBLISHED_TIPS_SUBDIR = 'published-tips';
const REPLICA_ID_FILENAME = 'replica-id';
const REMOTE_REFS_PREFIX = 'refs/remotes/';
const REPLICA_ID_PATTERN = /^[0-9a-f]{32}$/u;
const COMMIT_OID_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;
const TEMP_SUFFIX_BYTES = 8;
const MAX_ROTATION_DRAWS = 4;
const TIP_LOCK_ATTEMPTS = 20;

let tempFileCounter = 0;

/** Minimal Git history operations consulted by the copied-directory divergence fence. */
export type ReplicaDivergenceHistory = {
  readRefTargets(prefix: string): Promise<ReadonlyMap<string, string>>;
  isAncestor(potentialAncestor: string, descendant: string): Promise<boolean>;
};

/** Writable file handle returned by create-exclusive `open(..., 'wx')`. */
export type ExclusiveWriteHandle = {
  writeFile(data: string, encoding: 'utf8'): Promise<void>;
  close(): Promise<void>;
};

/** Filesystem operations used by `GitReplicaIdentityAdapter` under `$GIT_DIR/warp/`. */
export type ReplicaStorageFs = {
  mkdir(target: string, options: { readonly recursive: true }): Promise<string | undefined>;
  open(target: string, flags: 'wx'): Promise<ExclusiveWriteHandle>;
  readFile(target: string, encoding: 'utf8'): Promise<string>;
  link(existingPath: string, newPath: string): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  unlink(target: string): Promise<void>;
};

const DEFAULT_FS: ReplicaStorageFs = Object.freeze({
  mkdir: async (target, options) => await mkdir(target, options),
  open: async (target, flags) => await open(target, flags),
  readFile: async (target, encoding) => await readFile(target, encoding),
  link: async (existingPath, newPath) => { await link(existingPath, newPath); },
  rename: async (oldPath, newPath) => { await rename(oldPath, newPath); },
  unlink: async (target) => { await unlink(target); },
});

/** Construction inputs for `GitReplicaIdentityAdapter`. */
export type GitReplicaIdentityAdapterOptions = {
  readonly plumbing: GitPlumbing;
  readonly cwd: string;
  readonly history: ReplicaDivergenceHistory;
  readonly random: RandomPort;
  readonly fs?: ReplicaStorageFs;
};

/**
 * Git-backed persistent clone-local replica identity adapter (#1452).
 *
 * Stores a 128-bit lowercase hexadecimal identifier in `$GIT_DIR/warp/replica-id`
 * (per linked worktree or bare repo, never `$GIT_COMMON_DIR`), initialized lazily
 * via temp-file write + atomic `fs.link`, and fenced against byte-copied directories
 * (`cp -r`) across all actors sharing that replica via disjoint locked per-`(graph, writer)`
 * tip files under `$GIT_DIR/warp/published-tips/` and remote-tracking ancestry checks.
 */
export default class GitReplicaIdentityAdapter implements ReplicaIdentityPort {
  readonly #plumbing: GitPlumbing;
  readonly #cwd: string;
  readonly #history: ReplicaDivergenceHistory;
  readonly #random: RandomPort;
  readonly #fs: ReplicaStorageFs;
  #gitDir: string | null = null;

  constructor(options: GitReplicaIdentityAdapterOptions) {
    this.#plumbing = options.plumbing;
    this.#cwd = options.cwd;
    this.#history = options.history;
    this.#random = options.random;
    this.#fs = options.fs ?? DEFAULT_FS;
  }

  async resolveForWrite(options: ResolveReplicaIdentityOptions): Promise<ReplicaIdentity> {
    ReplicaIdentity.validateActor(options.actor);
    const warpDir = await this.#warpDir();
    const replica = await this.#loadOrCreateReplicaId(warpDir);
    if (!options.fenceDivergence) {
      return ReplicaIdentity.create(options.actor, replica);
    }
    const diverged = await this.#hasDiverged(warpDir, options.graph, replica);
    if (!diverged) {
      return ReplicaIdentity.create(options.actor, replica);
    }
    const rotated = this.#mintReplicaId(replica);
    await this.#writeFileAtomic(warpDir, path.join(warpDir, REPLICA_ID_FILENAME), `${rotated}\n`);
    return ReplicaIdentity.create(options.actor, rotated);
  }

  async recordPublishedTip(options: RecordPublishedTipOptions): Promise<void> {
    const warpDir = await this.#warpDir();
    const tipsDir = path.join(warpDir, PUBLISHED_TIPS_SUBDIR);
    await this.#ensureDir(tipsDir);
    const targetPath = tipFilePath(warpDir, options.graph, options.writer);
    await this.#withTipLock(`${targetPath}.lock`, async () => {
      await this.#updatePublishedTipLocked({ warpDir, tipsDir, targetPath, options });
    });
  }

  async #updatePublishedTipLocked(args: {
    readonly warpDir: string;
    readonly tipsDir: string;
    readonly targetPath: string;
    readonly options: RecordPublishedTipOptions;
  }): Promise<void> {
    const { warpDir, tipsDir, targetPath, options } = args;
    const existing = await this.#readPublishedTip(warpDir, options.graph, options.writer);
    if (existing === options.tipSha) {
      return;
    }
    if (existing !== null && await this.#isProvenAncestor(options.tipSha, existing)) {
      return;
    }
    await this.#writeFileAtomic(tipsDir, targetPath, `${options.tipSha}\n`);
  }

  async #withTipLock(lockPath: string, run: () => Promise<void>): Promise<void> {
    await this.#acquireTipLock(lockPath);
    try {
      await run();
    } finally {
      await removeQuietly(this.#fs, lockPath);
    }
  }

  async #acquireTipLock(lockPath: string): Promise<void> {
    for (let attempt = 0; attempt < TIP_LOCK_ATTEMPTS; attempt += 1) {
      if (await this.#tryAcquireTipLock(lockPath)) {
        return;
      }
      await setImmediate();
    }
    throw storageError('Timed out waiting for published tip lock');
  }

  async #tryAcquireTipLock(lockPath: string): Promise<boolean> {
    try {
      await writeExclusiveFile(this.#fs, lockPath, `${process.pid}\n`);
      return true;
    } catch (error) {
      if (nodeErrorCode(error) === 'EEXIST') {
        return false;
      }
      throw storageError('Failed to acquire published tip lock', error);
    }
  }

  async #warpDir(): Promise<string> {
    const gitDir = await this.#resolveGitDir();
    return path.join(gitDir, WARP_SUBDIR);
  }

  async #resolveGitDir(): Promise<string> {
    if (this.#gitDir !== null) {
      return this.#gitDir;
    }
    const raw = await this.#queryGitDir();
    if (raw.length === 0) {
      throw storageError('Git returned an empty directory path for replica identity storage');
    }
    this.#gitDir = path.resolve(this.#cwd, raw);
    return this.#gitDir;
  }

  /** Reads `git rev-parse --absolute-git-dir` via `executeStream` so trailing spaces in directory names survive. */
  async #queryGitDir(): Promise<string> {
    try {
      const stream = await this.#plumbing.executeStream({ args: ['rev-parse', '--absolute-git-dir'] });
      return await collectSingleLineStdout(stream);
    } catch (error) {
      if (error instanceof WarpError) {
        throw error;
      }
      throw storageError('Failed to resolve per-worktree Git directory for replica identity', error);
    }
  }

  async #loadOrCreateReplicaId(warpDir: string): Promise<string> {
    const replicaPath = path.join(warpDir, REPLICA_ID_FILENAME);
    const existing = await this.#readReplicaFileIfPresent(replicaPath);
    if (existing !== null) {
      return existing;
    }
    return await this.#createReplicaIdAtomic(warpDir, replicaPath);
  }

  async #readReplicaFileIfPresent(replicaPath: string): Promise<string | null> {
    const text = await this.#readUtf8OrNull(replicaPath, 'Failed to read replica ID file');
    return text === null ? null : requireValidReplicaId(text.trim());
  }

  /**
   * Publishes a complete replica ID file atomically via temp file + `fs.link`,
   * so concurrent creators either link atomically or observe `EEXIST` with the
   * winner's complete file already visible.
   */
  async #createReplicaIdAtomic(warpDir: string, replicaPath: string): Promise<string> {
    const candidate = this.#mintReplicaId();
    await this.#ensureDir(warpDir);
    const tempPath = this.#tempPath(warpDir);
    await this.#writeTempFile(tempPath, `${candidate}\n`);
    try {
      await this.#fs.link(tempPath, replicaPath);
      return candidate;
    } catch (error) {
      if (nodeErrorCode(error) === 'EEXIST') {
        return await this.#readRequiredReplicaId(replicaPath);
      }
      throw storageError('Failed to create clone-local replica ID file', error);
    } finally {
      await removeQuietly(this.#fs, tempPath);
    }
  }

  async #readRequiredReplicaId(replicaPath: string): Promise<string> {
    try {
      return requireValidReplicaId((await this.#fs.readFile(replicaPath, 'utf8')).trim());
    } catch (error) {
      if (error instanceof WarpError) {
        throw error;
      }
      throw storageError('Failed to read existing replica ID file', error);
    }
  }

  #mintReplicaId(avoid?: string): string {
    for (let attempt = 0; attempt < MAX_ROTATION_DRAWS; attempt += 1) {
      const id = hexEncode(drawEntropy(this.#random, REPLICA_ID_ENTROPY_BYTES));
      if (id !== avoid) {
        return id;
      }
    }
    throw storageError('RandomPort failed to produce a distinct replica identifier during rotation');
  }

  /**
   * Checks every local and remote-tracking writer ref in `graph` that uses `replica`
   * (across all actors), catching both direct-ref fetch divergence (Signal A) and
   * remote-tracking divergence (Signal B), including cross-actor `cp -r` divergence.
   */
  async #hasDiverged(warpDir: string, graph: string, replica: string): Promise<boolean> {
    const localTips = await this.#localTipsForReplica(graph, replica);
    for (const [writer, currentTip] of localTips) {
      const lastPublished = await this.#readPublishedTip(warpDir, graph, writer);
      if (lastPublished !== currentTip) {
        return true;
      }
    }
    return await this.#hasRemoteDivergence(graph, replica, localTips);
  }

  async #localTipsForReplica(graph: string, replica: string): Promise<Map<string, string>> {
    const targets = await this.#history.readRefTargets(buildWritersPrefix(graph));
    const result = new Map<string, string>();
    for (const [refName, tipSha] of targets) {
      const writer = parseWriterIdFromRef(refName);
      if (writer !== null && ReplicaIdentity.parseWriterId(writer)?.replica === replica) {
        result.set(writer, tipSha);
      }
    }
    return result;
  }

  async #hasRemoteDivergence(
    graph: string,
    replica: string,
    localTips: ReadonlyMap<string, string>,
  ): Promise<boolean> {
    const remoteTargets = await this.#history.readRefTargets(REMOTE_REFS_PREFIX);
    for (const [refName, remoteTip] of remoteTargets) {
      const writer = matchingRemoteWriter(refName, graph, replica);
      if (writer !== null && await this.#isDivergentRemoteTip(remoteTip, localTips.get(writer) ?? null)) {
        return true;
      }
    }
    return false;
  }

  async #isDivergentRemoteTip(remoteTip: string, currentTip: string | null): Promise<boolean> {
    if (remoteTip === currentTip) {
      return false;
    }
    return currentTip === null || !(await this.#isProvenAncestor(remoteTip, currentTip));
  }

  /** The cut of a shallow clone can hide the answer (#1677). Without proof a tip counts as unrelated, which gives a new identity at worst. */
  async #isProvenAncestor(ancestor: string, descendant: string): Promise<boolean> {
    try {
      return await this.#history.isAncestor(ancestor, descendant);
    } catch (error) {
      if (error instanceof ShallowHistoryError) {
        return false;
      }
      throw error;
    }
  }

  async #readPublishedTip(warpDir: string, graph: string, writer: string): Promise<string | null> {
    const raw = await this.#readUtf8OrNull(
      tipFilePath(warpDir, graph, writer),
      'Failed to read published tip record',
    );
    if (raw === null) {
      return null;
    }
    const trimmed = raw.trim();
    if (!COMMIT_OID_PATTERN.test(trimmed)) {
      throw storageError('Published tip record contains an invalid commit OID');
    }
    return trimmed;
  }

  async #ensureDir(dirPath: string): Promise<void> {
    try {
      await this.#fs.mkdir(dirPath, { recursive: true });
    } catch (error) {
      throw storageError('Failed to create $GIT_DIR/warp directory for replica identity', error);
    }
  }

  #tempPath(dirPath: string): string {
    tempFileCounter += 1;
    const entropy = hexEncode(drawEntropy(this.#random, TEMP_SUFFIX_BYTES));
    return path.join(dirPath, `.tmp-${process.pid}-${tempFileCounter}-${entropy}`);
  }

  async #writeTempFile(tempPath: string, content: string): Promise<void> {
    try {
      await writeExclusiveFile(this.#fs, tempPath, content);
    } catch (error) {
      await removeQuietly(this.#fs, tempPath);
      throw storageError('Failed to write temporary replica identity file', error);
    }
  }

  async #writeFileAtomic(dirPath: string, targetPath: string, content: string): Promise<void> {
    await this.#ensureDir(dirPath);
    const tempPath = this.#tempPath(dirPath);
    await this.#writeTempFile(tempPath, content);
    try {
      await this.#fs.rename(tempPath, targetPath);
    } catch (error) {
      await removeQuietly(this.#fs, tempPath);
      throw storageError('Failed to persist clone-local replica identity metadata', error);
    }
  }

  async #readUtf8OrNull(filePath: string, message: string): Promise<string | null> {
    try {
      return await this.#fs.readFile(filePath, 'utf8');
    } catch (error) {
      if (nodeErrorCode(error) === 'ENOENT') {
        return null;
      }
      throw storageError(message, error);
    }
  }
}

async function collectSingleLineStdout(stream: CollectableStream): Promise<string> {
  const collected = await stream.collect({ asString: true });
  await assertStreamSucceeded(stream);
  const raw = typeof collected === 'string' ? collected : textDecode(collected);
  return raw.replace(/\r?\n$/u, '');
}

async function assertStreamSucceeded(stream: CollectableStream): Promise<void> {
  if (stream.finished === undefined) {
    return;
  }
  const exit = await stream.finished;
  if (exit.code === null) {
    throw storageError('Git rev-parse ended without an exit code');
  }
  if ((exit.code ?? 0) !== 0) {
    throw storageError(`Git rev-parse exited with status ${String(exit.code)}`);
  }
}

async function writeExclusiveFile(fsApi: ReplicaStorageFs, filePath: string, content: string): Promise<void> {
  const handle = await fsApi.open(filePath, 'wx');
  try {
    await handle.writeFile(content, 'utf8');
  } finally {
    await handle.close();
  }
}

async function removeQuietly(fsApi: ReplicaStorageFs, filePath: string): Promise<void> {
  try {
    await fsApi.unlink(filePath);
  } catch {
    // Best-effort temp or lockfile cleanup.
  }
}

function tipFilePath(warpDir: string, graph: string, writer: string): string {
  const key = createHash('sha256').update(`${graph}\0${writer}`, 'utf8').digest('hex');
  return path.join(warpDir, PUBLISHED_TIPS_SUBDIR, `${key}.txt`);
}

function requireValidReplicaId(value: string): string {
  if (!REPLICA_ID_PATTERN.test(value)) {
    throw storageError('Clone-local replica ID file contains an invalid identifier');
  }
  return value;
}

function matchingRemoteWriter(refName: string, graph: string, replica: string): string | null {
  const writer = extractRemoteWriterId(refName, graph);
  if (writer === null) {
    return null;
  }
  return ReplicaIdentity.parseWriterId(writer)?.replica === replica ? writer : null;
}

function extractRemoteWriterId(refName: string, graph: string): string | null {
  if (!refName.startsWith(REMOTE_REFS_PREFIX)) {
    return null;
  }
  const withoutPrefix = refName.slice(REMOTE_REFS_PREFIX.length);
  const warpMatch = extractAfterMarker(withoutPrefix, `/warp/${graph}/writers/`);
  if (warpMatch !== null) {
    return warpMatch;
  }
  return withoutPrefix.includes('/warp/') ? null : extractAfterMarker(withoutPrefix, `/${graph}/writers/`);
}

function extractAfterMarker(withoutPrefix: string, marker: string): string | null {
  const idx = withoutPrefix.lastIndexOf(marker);
  if (idx <= 0) {
    return null;
  }
  const candidate = withoutPrefix.slice(idx + marker.length);
  return candidate.length > 0 && !candidate.includes('/') ? candidate : null;
}

function nodeErrorCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return null;
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : 'replica storage failure';
}

function storageError(message: string, cause?: unknown): WarpError {
  return new WarpError(message, REPLICA_ID_STORAGE_ERROR_CODE, {
    ...(cause === undefined ? {} : { context: { cause: describeCause(cause) } }),
  });
}
