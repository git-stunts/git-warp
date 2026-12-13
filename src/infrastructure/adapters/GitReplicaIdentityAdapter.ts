import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import ReplicaIdentity, { REPLICA_ID_ENTROPY_BYTES } from '../../domain/api/ReplicaIdentity.ts';
import WarpError from '../../domain/errors/WarpError.ts';
import { drawEntropy } from '../../domain/utils/EntropyDraw.ts';
import { buildWriterRef } from '../../domain/utils/RefLayout.ts';
import { hexEncode } from '../../domain/utils/bytes.ts';
import type RandomPort from '../../ports/RandomPort.ts';
import type ReplicaIdentityPort from '../../ports/ReplicaIdentityPort.ts';
import type {
  RecordPublishedTipOptions,
  ResolveReplicaIdentityOptions,
} from '../../ports/ReplicaIdentityPort.ts';
import type { GitPlumbing } from './gitErrorClassification.ts';

/** Error code raised when clone-local replica storage under `$GIT_DIR/warp/` cannot be read or written. */
export const REPLICA_ID_STORAGE_ERROR_CODE = 'E_REPLICA_ID_STORAGE';

const WARP_SUBDIR = 'warp';
const REPLICA_ID_FILENAME = 'replica-id';
const PUBLISHED_TIPS_FILENAME = 'published-tips.json';
const REMOTE_REFS_PREFIX = 'refs/remotes/';
const REPLICA_ID_PATTERN = /^[0-9a-f]{32}$/u;
const WINNER_READ_ATTEMPTS = 5;
const MAX_ROTATION_DRAWS = 4;

let tempFileCounter = 0;

/** Minimal Git history operations consulted by the copied-directory divergence fence. */
export type ReplicaDivergenceHistory = {
  readRef(ref: string): Promise<string | null>;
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
  rename(oldPath: string, newPath: string): Promise<void>;
  unlink(target: string): Promise<void>;
};

const DEFAULT_FS: ReplicaStorageFs = Object.freeze({
  mkdir: async (target, options) => await mkdir(target, options),
  open: async (target, flags) => await open(target, flags),
  readFile: async (target, encoding) => await readFile(target, encoding),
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

type PublishedTipsIndex = Map<string, Map<string, string>>;

/**
 * Git-backed persistent clone-local replica identity adapter (#1452).
 *
 * Stores a 128-bit lowercase hexadecimal identifier in `$GIT_DIR/warp/replica-id`
 * (per linked worktree or bare repo, never `$GIT_COMMON_DIR`), initialized lazily
 * via create-exclusive `open('wx')` and fenced against byte-copied directories
 * (`cp -r`) via `$GIT_DIR/warp/published-tips.json` and remote-tracking ancestry checks.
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
    const candidate = ReplicaIdentity.create(options.actor, replica);
    if (!options.fenceDivergence) {
      return candidate;
    }
    const diverged = await this.#hasDiverged(warpDir, options.graph, candidate.writer);
    if (!diverged) {
      return candidate;
    }
    const rotated = this.#mintReplicaId(replica);
    await this.#writeFileAtomic(warpDir, path.join(warpDir, REPLICA_ID_FILENAME), `${rotated}\n`);
    return ReplicaIdentity.create(options.actor, rotated);
  }

  async recordPublishedTip(options: RecordPublishedTipOptions): Promise<void> {
    const warpDir = await this.#warpDir();
    const tips = await this.#readPublishedTips(warpDir);
    const graphTips = tips.get(options.graph) ?? new Map<string, string>();
    graphTips.set(options.writer, options.tipSha);
    tips.set(options.graph, graphTips);
    await this.#writeFileAtomic(
      warpDir,
      path.join(warpDir, PUBLISHED_TIPS_FILENAME),
      serializePublishedTips(tips),
    );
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

  async #queryGitDir(): Promise<string> {
    try {
      return (await this.#plumbing.execute({ args: ['rev-parse', '--absolute-git-dir'] })).trim();
    } catch (error) {
      throw storageError('Failed to resolve per-worktree Git directory for replica identity', error);
    }
  }

  async #loadOrCreateReplicaId(warpDir: string): Promise<string> {
    const replicaPath = path.join(warpDir, REPLICA_ID_FILENAME);
    const existing = await this.#readReplicaFileIfPresent(replicaPath);
    if (existing !== null) {
      return existing;
    }
    await this.#ensureWarpDir(warpDir);
    return await this.#createReplicaIdExclusive(replicaPath);
  }

  async #readReplicaFileIfPresent(replicaPath: string): Promise<string | null> {
    const text = await this.#readUtf8OrNull(replicaPath, 'Failed to read replica ID file');
    if (text === null) {
      return null;
    }
    const trimmed = text.trim();
    return trimmed.length === 0
      ? await this.#readWinnerReplicaId(replicaPath)
      : requireValidReplicaId(trimmed);
  }

  async #createReplicaIdExclusive(replicaPath: string): Promise<string> {
    const candidate = this.#mintReplicaId();
    try {
      await writeExclusiveFile(this.#fs, replicaPath, `${candidate}\n`);
      return candidate;
    } catch (error) {
      if (nodeErrorCode(error) === 'EEXIST') {
        return await this.#readWinnerReplicaId(replicaPath);
      }
      throw storageError('Failed to create clone-local replica ID file', error);
    }
  }

  async #readWinnerReplicaId(replicaPath: string): Promise<string> {
    for (let attempt = 0; attempt < WINNER_READ_ATTEMPTS; attempt += 1) {
      const text = await this.#readUtf8Required(replicaPath, 'Failed to read existing replica ID file');
      const trimmed = text.trim();
      if (trimmed.length > 0) {
        return requireValidReplicaId(trimmed);
      }
      await setImmediate();
    }
    throw storageError('Clone-local replica ID file remained empty after concurrent creation');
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

  async #hasDiverged(warpDir: string, graph: string, writer: string): Promise<boolean> {
    const currentTip = await this.#history.readRef(buildWriterRef(graph, writer));
    const tips = await this.#readPublishedTips(warpDir);
    const lastPublishedTip = tips.get(graph)?.get(writer) ?? null;
    if (currentTip !== null && lastPublishedTip !== currentTip) {
      return true;
    }
    return await this.#hasRemoteDivergence(graph, writer, currentTip);
  }

  async #hasRemoteDivergence(graph: string, writer: string, currentTip: string | null): Promise<boolean> {
    const remoteTargets = await this.#history.readRefTargets(REMOTE_REFS_PREFIX);
    for (const [refName, remoteTip] of remoteTargets) {
      if (matchesRemoteWriterRef(refName, graph, writer) && await this.#isDivergentRemoteTip(remoteTip, currentTip)) {
        return true;
      }
    }
    return false;
  }

  async #isDivergentRemoteTip(remoteTip: string, currentTip: string | null): Promise<boolean> {
    if (remoteTip === currentTip) {
      return false;
    }
    return currentTip === null || !(await this.#history.isAncestor(remoteTip, currentTip));
  }

  async #readPublishedTips(warpDir: string): Promise<PublishedTipsIndex> {
    const tipsPath = path.join(warpDir, PUBLISHED_TIPS_FILENAME);
    const raw = await this.#readUtf8OrNull(tipsPath, 'Failed to read published tips journal');
    return raw === null ? new Map<string, Map<string, string>>() : parsePublishedTips(raw);
  }

  async #ensureWarpDir(warpDir: string): Promise<void> {
    try {
      await this.#fs.mkdir(warpDir, { recursive: true });
    } catch (error) {
      throw storageError('Failed to create $GIT_DIR/warp directory for replica identity', error);
    }
  }

  async #writeFileAtomic(warpDir: string, targetPath: string, content: string): Promise<void> {
    await this.#ensureWarpDir(warpDir);
    tempFileCounter += 1;
    const tempPath = path.join(warpDir, `.tmp-${process.pid}-${tempFileCounter}`);
    try {
      await writeExclusiveFile(this.#fs, tempPath, content);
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

  async #readUtf8Required(filePath: string, message: string): Promise<string> {
    try {
      return await this.#fs.readFile(filePath, 'utf8');
    } catch (error) {
      throw storageError(message, error);
    }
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
    // Best-effort temp cleanup after a failed atomic write.
  }
}

function requireValidReplicaId(value: string): string {
  if (!REPLICA_ID_PATTERN.test(value)) {
    throw storageError('Clone-local replica ID file contains an invalid identifier');
  }
  return value;
}

function matchesRemoteWriterRef(refName: string, graph: string, writer: string): boolean {
  if (!refName.startsWith(REMOTE_REFS_PREFIX)) {
    return false;
  }
  const withoutPrefix = refName.slice(REMOTE_REFS_PREFIX.length);
  const slash = withoutPrefix.indexOf('/');
  if (slash <= 0) {
    return false;
  }
  const remotePath = withoutPrefix.slice(slash + 1);
  const graphWriterSuffix = `${graph}/writers/${writer}`;
  return remotePath === `warp/${graphWriterSuffix}` || remotePath === graphWriterSuffix;
}

function parsePublishedTips(raw: string): PublishedTipsIndex {
  const parsed = parseJsonObject(raw);
  const index: PublishedTipsIndex = new Map();
  for (const [graph, entry] of Object.entries(parsed)) {
    index.set(graph, parseGraphTips(entry));
  }
  return index;
}

function parseJsonObject(raw: string): Readonly<Record<string, unknown>> {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw storageError('Published tips journal contains invalid JSON', error);
  }
  if (!isPlainRecord(value)) {
    throw storageError('Published tips journal must be a JSON object');
  }
  return value;
}

function parseGraphTips(entry: unknown): Map<string, string> {
  if (!isPlainRecord(entry)) {
    throw storageError('Published tips journal graph entry must be a JSON object');
  }
  const map = new Map<string, string>();
  for (const [writer, tip] of Object.entries(entry)) {
    if (typeof tip !== 'string' || tip.length === 0) {
      throw storageError('Published tips journal tip entry must be a non-empty string');
    }
    map.set(writer, tip);
  }
  return map;
}

function serializePublishedTips(index: PublishedTipsIndex): string {
  const graphs: Array<readonly [string, Record<string, string>]> = [];
  for (const [graph, writerMap] of index) {
    graphs.push([graph, Object.fromEntries(writerMap.entries())]);
  }
  return `${JSON.stringify(Object.fromEntries(graphs), null, 2)}\n`;
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
