/**
 * In-memory persistence adapter for WARP graph storage.
 *
 * Implements the same GraphPersistencePort contract as GitTimelineHistoryAdapter
 * but stores all data in Maps. Designed for fast unit/integration tests.
 */
import type { CommitLogChunk, CommitNodeOptions, LogNodesOptions, NodeInfo, PingResult } from '../../src/ports/CommitPort.ts';
import type { ListRefsOptions, RefTargetsOptions } from '../../src/ports/RefPort.ts';
import GraphPersistencePort from '../../src/ports/GraphPersistencePort.ts';
import nodeInfosOf from './nodeInfosOf.ts';
import WarpStream from '../../src/domain/stream/WarpStream.ts';
import PersistenceError from '../../src/domain/errors/PersistenceError.ts';
import WarpError from '../../src/domain/errors/WarpError.ts';
import TreeEntryFound from '../../src/domain/tree/TreeEntryFound.ts';
import type TreeEntryLimit from '../../src/domain/tree/TreeEntryLimit.ts';
import TreeEntryMissing from '../../src/domain/tree/TreeEntryMissing.ts';
import TreeEntryPath from '../../src/domain/tree/TreeEntryPath.ts';
import TreeEntryPrefixBatch from '../../src/domain/tree/TreeEntryPrefixBatch.ts';
import type { TreeEntryProbeResult } from '../../src/domain/tree/TreeEntryProbeResult.ts';
import type { GitTreeCommitOptions } from '../../src/infrastructure/adapters/GitTimelineHistoryAdapter.ts';
import { admitListingLimit, validateOid, validateRef, validateLimit, validateConfigKey } from '../../src/infrastructure/adapters/adapterValidation.ts';
import {
  type HashFn,
  type TreeEntry,
  toBytes,
  prepareHash,
  hashBlob,
  hashTree,
  hashCommit,
  parseMktreeEntry,
} from './inMemoryHashing.ts';

const EMPTY_TREE_OID = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

interface CommitRecord {
  readonly treeOid: string;
  readonly parents: string[];
  readonly message: string;
  readonly author: string;
  readonly date: string;
}

/** Commit time when no clock is injected: fixed, so the fake never reads the wall clock. */
const DEFAULT_COMMIT_EPOCH_MS = 0;

interface InMemoryAdapterOptions {
  readonly author?: string;
  readonly clock?: { now(): number };
  readonly hash?: HashFn;
}

function treeEntryIndex(entries: readonly TreeEntry[]): Map<string, TreeEntry> {
  const index = new Map<string, TreeEntry>();
  for (const entry of entries) {
    index.set(entry.path, entry);
  }
  return index;
}

function compareTreeEntryFoundPath(left: TreeEntryFound, right: TreeEntryFound): number {
  const leftPath = left.path.value;
  const rightPath = right.path.value;
  if (leftPath < rightPath) {
    return -1;
  }
  if (leftPath > rightPath) {
    return 1;
  }
  return 0;
}

export default class InMemoryGraphAdapter extends GraphPersistencePort {
  private readonly _author: string;
  private readonly _clock: { now(): number };
  private readonly _hash: Promise<HashFn | null>;
  private readonly _commits = new Map<string, CommitRecord>();
  private readonly _blobs = new Map<string, Uint8Array>();
  private readonly _trees = new Map<string, TreeEntry[]>();
  private readonly _treeEntryIndexes = new Map<string, Map<string, TreeEntry>>();
  private readonly _refs = new Map<string, string>();
  private readonly _config = new Map<string, string>();

  constructor(options?: InMemoryAdapterOptions) {
    super();
    const opts = options ?? {};
    this._author = (opts.author !== undefined && opts.author.length > 0) ? opts.author : 'InMemory <inmemory@test>';
    this._clock = opts.clock ?? { now: () => DEFAULT_COMMIT_EPOCH_MS };
    this._hash = prepareHash(opts.hash);
  }

  // -- TreePort -------------------------------------------------------------

  get emptyTree(): string {
    return EMPTY_TREE_OID;
  }

  async writeTree(entries: string[]): Promise<string> {
    const hash = await this._ensureHashReady();
    const parsed = entries.map(line => parseMktreeEntry(line));
    const oid = hashTree(hash, parsed);
    this._trees.set(oid, parsed);
    this._treeEntryIndexes.set(oid, treeEntryIndex(parsed));
    return oid;
  }

  async readTreeOids(treeOid: string): Promise<Record<string, string>> {
    validateOid(treeOid);
    if (treeOid === EMPTY_TREE_OID) {
      return {};
    }
    const entries = this._trees.get(treeOid);
    if (entries === undefined) {
      throw new PersistenceError(`Tree not found: ${treeOid}`, PersistenceError.E_MISSING_OBJECT);
    }
    const result = new Map<string, string>();
    for (const e of entries) {
      result.set(e.path, e.oid);
    }
    return Object.fromEntries(result);
  }

  async readTreeEntryOid(treeOid: string, path: TreeEntryPath): Promise<TreeEntryProbeResult> {
    validateOid(treeOid);
    if (treeOid === EMPTY_TREE_OID) {
      return new TreeEntryMissing(path);
    }
    const entry = this._requireTreeEntryIndex(treeOid).get(path.value);
    if (entry !== undefined) {
      return new TreeEntryFound({ path, oid: entry.oid });
    }
    return new TreeEntryMissing(path);
  }

  async readTreeEntryPrefix(
    treeOid: string,
    prefix: TreeEntryPath,
    limit: TreeEntryLimit,
  ): Promise<TreeEntryPrefixBatch> {
    validateOid(treeOid);
    if (treeOid === EMPTY_TREE_OID) {
      return new TreeEntryPrefixBatch({ prefix, limit, entries: [] });
    }
    const entries = this._requireTreeEntries(treeOid);
    const matches: TreeEntryFound[] = [];
    const normalizedPrefix = prefix.withoutTrailingSlash();
    const childPrefix = `${normalizedPrefix.value}/`;
    for (const entry of entries) {
      if (entry.path.startsWith(childPrefix)) {
        matches.push(new TreeEntryFound({
          path: new TreeEntryPath(entry.path),
          oid: entry.oid,
        }));
      }
    }
    matches.sort(compareTreeEntryFoundPath);
    return new TreeEntryPrefixBatch({ prefix, limit, entries: matches.slice(0, limit.value) });
  }

  /** One tree object's own entries, as the real object session reads them: no recursion into subtrees. */
  async readTreeObjectEntries(treeOid: string): Promise<readonly { readonly mode: string; readonly type: string; readonly oid: string; readonly name: string }[]> {
    validateOid(treeOid);
    if (treeOid === EMPTY_TREE_OID) {
      return [];
    }
    return this._requireTreeEntries(treeOid).map(({ mode, path, oid }) => ({ mode, type: mode === '040000' ? 'tree' : 'blob', oid, name: path }));
  }

  async readTree(treeOid: string): Promise<Record<string, Uint8Array>> {
    const oids = await this.readTreeOids(treeOid);
    const files = new Map<string, Uint8Array>();
    for (const [path, oid] of Object.entries(oids)) {
      files.set(path, await this.readBlob(oid));
    }
    return Object.fromEntries(files);
  }

  private _requireTreeEntries(treeOid: string): TreeEntry[] {
    const entries = this._trees.get(treeOid);
    if (entries === undefined) {
      throw new PersistenceError(`Tree not found: ${treeOid}`, PersistenceError.E_MISSING_OBJECT);
    }
    return entries;
  }

  private _requireTreeEntryIndex(treeOid: string): Map<string, TreeEntry> {
    const entryIndex = this._treeEntryIndexes.get(treeOid);
    if (entryIndex === undefined) {
      throw new PersistenceError(`Tree not found: ${treeOid}`, PersistenceError.E_MISSING_OBJECT);
    }
    return entryIndex;
  }

  // -- BlobPort -------------------------------------------------------------

  async writeBlob(content: Uint8Array | string): Promise<string> {
    const hash = await this._ensureHashReady();
    const bytes = toBytes(content);
    const oid = hashBlob(hash, bytes);
    this._blobs.set(oid, bytes);
    return oid;
  }

  async readBlob(oid: string): Promise<Uint8Array> {
    validateOid(oid);
    const buf = this._blobs.get(oid);
    if (buf === undefined) {
      throw new PersistenceError(`Blob not found: ${oid}`, PersistenceError.E_MISSING_OBJECT);
    }
    return buf;
  }

  async readObjectType(oid: string): Promise<'blob' | 'tree' | 'commit'> {
    validateOid(oid);
    if (this._blobs.has(oid)) {
      return 'blob';
    }
    if (oid === EMPTY_TREE_OID || this._trees.has(oid)) {
      return 'tree';
    }
    if (this._commits.has(oid)) {
      return 'commit';
    }
    throw new PersistenceError(`Object not found: ${oid}`, PersistenceError.E_MISSING_OBJECT);
  }

  // -- CommitPort -----------------------------------------------------------

  async commitNode({ message, parents = [] }: CommitNodeOptions): Promise<string> {
    for (const p of parents) {
      validateOid(p);
    }
    return await this._createCommit(EMPTY_TREE_OID, parents, message);
  }

  async commitNodeWithTree({ treeOid, parents = [], message }: GitTreeCommitOptions): Promise<string> {
    validateOid(treeOid);
    for (const p of parents) {
      validateOid(p);
    }
    return await this._createCommit(treeOid, parents, message);
  }

  async showNode(sha: string): Promise<string> {
    validateOid(sha);
    const commit = this._commits.get(sha);
    if (commit === undefined) {
      throw new PersistenceError(`Commit not found: ${sha}`, PersistenceError.E_MISSING_OBJECT);
    }
    return commit.message;
  }

  async getNodeInfo(sha: string): Promise<NodeInfo> {
    validateOid(sha);
    const commit = this._commits.get(sha);
    if (commit === undefined) {
      throw new PersistenceError(`Commit not found: ${sha}`, PersistenceError.E_MISSING_OBJECT);
    }
    return {
      sha,
      message: commit.message,
      author: commit.author,
      date: commit.date,
      parents: [...commit.parents],
    };
  }

  /** What `getNodeInfo` answers for each id; rejects at the first id it cannot answer. */
  async getNodeInfos(shas: readonly string[]): Promise<ReadonlyMap<string, NodeInfo>> {
    return await nodeInfosOf(this, shas);
  }

  async getCommitTree(sha: string): Promise<string> {
    validateOid(sha);
    const commit = this._commits.get(sha);
    if (commit === undefined) {
      throw new PersistenceError(`Commit not found: ${sha}`, PersistenceError.E_MISSING_OBJECT);
    }
    return commit.treeOid;
  }

  /** No clone, so no cut (#1677). */
  async writerHistoryCut(): Promise<null> {
    return await Promise.resolve(null);
  }

  async nodeExists(sha: string): Promise<boolean> {
    validateOid(sha);
    return this._commits.has(sha);
  }

  async countNodes(ref: string): Promise<number> {
    validateRef(ref);
    const tip = this._resolveRef(ref);
    if (tip === null) {
      throw new PersistenceError(`Ref not found: ${ref}`, PersistenceError.E_REF_NOT_FOUND);
    }
    return this._countReachable(tip);
  }

  async logNodes({ ref, limit = 50, format: _format, firstParent, stopAt }: LogNodesOptions): Promise<string> {
    validateRef(ref);
    validateLimit(limit);
    const records = this._walkLog({ ref, limit, firstParent: firstParent ?? false, stopAt });
    if (typeof _format !== 'string' || _format.length === 0) {
      return records.map(c =>
        `commit ${c.sha}\nAuthor: ${c.author}\nDate:   ${c.date}\n\n    ${c.message}\n`,
      ).join('\n');
    }
    return records.map(c => this._formatCommitRecord(c)).join('\0') + (records.length > 0 ? '\0' : '');
  }

  async logNodesStream({ ref, limit = 1000000, format: _format, firstParent, stopAt }: LogNodesOptions): Promise<WarpStream<CommitLogChunk>> {
    validateRef(ref);
    validateLimit(limit);
    const records = this._walkLog({ ref, limit, firstParent: firstParent ?? false, stopAt });
    const formatted = records.map(c => this._formatCommitRecord(c)).join('\0') + (records.length > 0 ? '\0' : '');
    return WarpStream.of<CommitLogChunk>(formatted);
  }

  async ping(): Promise<PingResult> {
    return { ok: true, latencyMs: 0 };
  }

  // -- RefPort --------------------------------------------------------------

  async updateRef(ref: string, oid: string): Promise<void> {
    validateRef(ref);
    validateOid(oid);
    this._refs.set(ref, oid);
  }

  async readRef(ref: string): Promise<string | null> {
    validateRef(ref);
    return this._refs.get(ref) ?? null;
  }

  async deleteRef(ref: string): Promise<void> {
    validateRef(ref);
    this._refs.delete(ref);
  }

  async compareAndDeleteRef(ref: string, expectedOid: string): Promise<boolean> {
    validateRef(ref);
    validateOid(expectedOid);
    if ((this._refs.get(ref) ?? null) !== expectedOid) {
      return false;
    }
    this._refs.delete(ref);
    return true;
  }

  async compareAndSwapRef(ref: string, newOid: string, expectedOid: string | null): Promise<void> {
    validateRef(ref);
    validateOid(newOid);
    if (typeof expectedOid === 'string' && expectedOid.length > 0) {
      validateOid(expectedOid);
    }
    const current = this._refs.get(ref) ?? null;
    if (current !== expectedOid) {
      const display = (v: string | null): string => (typeof v === 'string' && v.length > 0 ? v : '(none)');
      throw new PersistenceError(
        `CAS mismatch on ${ref}: expected ${display(expectedOid)}, got ${display(current)}`,
        PersistenceError.E_REF_IO,
      );
    }
    this._refs.set(ref, newOid);
  }

  async listRefs(prefix: string, options?: ListRefsOptions): Promise<string[]> {
    validateRef(prefix);
    const bound = admitListingLimit(options?.limit);
    const sorted = this._filterRefsByPrefix(prefix);
    return bound === null ? sorted : sorted.slice(0, bound);
  }

  /** Every ref under `prefix` with its target, as one listing (the cone feed reads tips this way). */
  async readRefTargets(
    prefix: string,
    options?: RefTargetsOptions,
  ): Promise<ReadonlyMap<string, string>> {
    validateRef(prefix);
    const targets = new Map<string, string>();
    const limit = options?.maxEntries;
    for (const ref of this._filterRefsByPrefix(prefix)) {
      if (limit !== undefined && targets.size >= limit) {
        break;
      }
      targets.set(ref, this._refs.get(ref) ?? '');
    }
    return targets;
  }

  // -- ConfigPort -----------------------------------------------------------

  async configGet(key: string): Promise<string | null> {
    validateConfigKey(key);
    return this._config.get(key) ?? null;
  }

  async configSet(key: string, value: string): Promise<void> {
    validateConfigKey(key);
    if (typeof value !== 'string') {
      throw new WarpError('Config value must be a string', 'E_INVALID_INPUT');
    }
    this._config.set(key, value);
  }

  // -- Private helpers ------------------------------------------------------

  private _filterRefsByPrefix(prefix: string): string[] {
    const result: string[] = [];
    for (const key of this._refs.keys()) {
      if (key.startsWith(prefix)) {
        result.push(key);
      }
    }
    return result.sort();
  }

  private async _createCommit(treeOid: string, parents: string[], message: string): Promise<string> {
    const hash = await this._ensureHashReady();
    const date = new Date(this._clock.now()).toISOString();
    const sha = hashCommit(hash, { treeOid, parents, message, author: this._author, date });
    this._commits.set(sha, { treeOid, parents: [...parents], message, author: this._author, date });
    return sha;
  }

  private async _ensureHashReady(): Promise<HashFn> {
    const hash = await this._hash;
    if (hash !== null) {
      return hash;
    }
    throw new WarpError(
      'No hash function available. Pass { hash } to InMemoryGraphAdapter constructor.',
      'E_NO_HASH',
    );
  }

  private _resolveRef(ref: string): string | null {
    const fromRefs = this._refs.get(ref);
    if (fromRefs !== undefined) {
      return fromRefs;
    }
    if (this._commits.has(ref)) {
      return ref;
    }
    return null;
  }

  private _walkLog({ ref, limit, firstParent, stopAt }: {
    ref: string;
    limit: number;
    firstParent: boolean;
    stopAt: string | undefined;
  }): (CommitRecord & { sha: string })[] {
    const tip = this._resolveRef(ref);
    if (tip === null) {
      return [];
    }
    const all = this._collectCommits({ startSha: tip, firstParent, stopAt });
    all.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    return all.slice(0, limit);
  }

  private _countReachable(startSha: string): number {
    const visited = new Set<string>();
    let count = 0;
    const stack = [startSha];
    while (stack.length > 0) {
      const sha = stack.pop()!;
      if (visited.has(sha)) {
        continue;
      }
      visited.add(sha);
      const commit = this._commits.get(sha);
      if (commit !== undefined) {
        count++;
        for (const p of commit.parents) {
          stack.push(p);
        }
      }
    }
    return count;
  }

  /** Every commit reachable from `sha`, used to exclude a `stopAt` boundary. */
  private _reachableFrom(sha: string): Set<string> {
    const seen = new Set<string>();
    const queue = [sha];
    let head = 0;
    while (head < queue.length) {
      const current = queue[head++]!;
      if (seen.has(current)) {
        continue;
      }
      seen.add(current);
      const commit = this._commits.get(current);
      if (commit !== undefined) {
        queue.push(...commit.parents);
      }
    }
    return seen;
  }

  /**
   * Collects commits reachable from `startSha`.
   *
   * With `firstParent`, traversal follows only each commit's first parent, so
   * a merge's side branch is never collected — matching `git log --first-parent`
   * and the `LogNodesOptions.firstParent` contract.
   *
   * `stopAt` excludes that commit and everything reachable from it, matching
   * the `stopAt..ref` range semantics of `LogNodesOptions.stopAt`.
   */
  private _collectCommits({ startSha, firstParent, stopAt }: {
    startSha: string;
    firstParent: boolean;
    stopAt: string | undefined;
  }): (CommitRecord & { sha: string })[] {
    // `stopAt` accepts a ref name as well as a SHA, exactly as the Git adapter
    // does when it builds a `stopAt..ref` range. Resolving first keeps a
    // boundary ref from silently excluding nothing here but everything there.
    const excludedTip = stopAt === undefined ? null : this._resolveRef(stopAt);
    const excluded = excludedTip === null
      ? new Set<string>()
      : this._reachableFrom(excludedTip);
    const all: (CommitRecord & { sha: string })[] = [];
    const visited = new Set<string>();
    const queue = [startSha];
    let head = 0;
    while (head < queue.length) {
      const sha = queue[head++]!;
      if (visited.has(sha) || excluded.has(sha)) {
        continue;
      }
      visited.add(sha);
      const commit = this._commits.get(sha);
      if (commit !== undefined) {
        all.push({ sha, ...commit });
        const parents = firstParent ? commit.parents.slice(0, 1) : commit.parents;
        for (const p of parents) {
          if (!visited.has(p)) {
            queue.push(p);
          }
        }
      }
    }
    return all;
  }

  private _formatCommitRecord(c: CommitRecord & { sha: string }): string {
    return `${c.sha}\n${c.author}\n${c.date}\n${c.parents.join(' ')}\n${c.message}`;
  }
}
