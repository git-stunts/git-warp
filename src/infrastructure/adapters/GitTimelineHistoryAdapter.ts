/**
 * Git-backed adapter for WARP timeline history.
 *
 * Translates graph operations into Git plumbing commands. Implements the
 * composite GraphPersistencePort (CommitPort + BlobPort + TreePort +
 * RefPort + ConfigPort).
 */
import { GitPersistenceAdapter } from '@git-stunts/git-cas';
import type {
  CommitLogChunk,
  CommitNodeOptions,
  LogNodesOptions,
  NodeInfo,
  PingResult,
} from '../../ports/CommitPort.ts';
import type { ListRefsOptions, RefTargetsOptions } from '../../ports/RefPort.ts';
import type TreeEntryLimit from '../../domain/tree/TreeEntryLimit.ts';
import type TreeEntryPath from '../../domain/tree/TreeEntryPath.ts';
import type TreeEntryPrefixBatch from '../../domain/tree/TreeEntryPrefixBatch.ts';
import type { TreeEntryProbeResult } from '../../domain/tree/TreeEntryProbeResult.ts';
import type ShallowHistoryError from '../../domain/errors/ShallowHistoryError.ts';
import { buildWritersPrefix } from '../../domain/utils/RefLayout.ts';
import AdapterValidationError from '../../domain/errors/AdapterValidationError.ts';
import GraphPersistencePort from '../../ports/GraphPersistencePort.ts';
import { buildLogArgs } from './GitLogArgs.ts';
import GitCasGraphReaderAdapter from './GitCasGraphReaderAdapter.ts';
import { readGitCommitNodeInfo, readGitCommitNodeInfos } from './GitCommitNodeInfoRead.ts';
import readFirstParentLog from './GitFirstParentLog.ts';
import GitShallowFile from './GitShallowFile.ts';
import GitShallowHistory from './GitShallowHistory.ts';
import { COMMIT_LOG_FORMAT } from '../../domain/services/GitLogParser.ts';
import GitRecursiveTreeOidReaderAdapter from './GitRecursiveTreeOidReaderAdapter.ts';
import AlfredOperationPolicyAdapter from './AlfredOperationPolicyAdapter.ts';
import WarpStream from '../../domain/stream/WarpStream.ts';
import { textEncode } from '../../domain/utils/bytes.ts';
import { admitListingLimit, validateOid, validateRef, validateConfigKey, validateLogRequest } from './adapterValidation.ts';
import {
  type GitPlumbing,
  type GitError,
  getExitCode,
  isDanglingObjectError,
  wrapGitError,
  toGitError,
  DEFAULT_RETRY_OPTIONS,
} from './gitErrorClassification.ts';
import type OperationPolicyPort from '../../ports/OperationPolicyPort.ts';
import type { OperationPolicyExecuteOptions } from '../../ports/OperationPolicyPort.ts';
import { createGitCasRetryPolicy } from './GitCasRetryPolicy.ts';
import { assertBlobExistsForEmptyRead } from './GitEmptyBlobProbe.ts';
import {
  parseRefTargetListing,
  refTargetListingArgs,
  validateRefListingMaxEntries,
} from './GitRefTargetListing.ts';
import type { GitTreeObjectEntry } from './GitTreeObjectEntry.ts';
export type { GitPlumbing, GitError, CollectableStream } from './gitErrorClassification.ts';

export type GitTimelineHistoryAdapterOptions = {
  readonly plumbing: GitPlumbing;
  readonly retryOptions?: Partial<OperationPolicyExecuteOptions>;
  readonly policy?: OperationPolicyPort;
};

/** Infrastructure-only tree-backed commit operation. */
export type GitTreeCommitOptions = {
  treeOid: string;
  parents?: string[];
  message: string;
  sign?: boolean;
};
/**
 * Normalizes graph blob writes to the content shape expected by git-cas.
 */
function toGitCasBlobContent(content: Uint8Array | string): Uint8Array {
  if (typeof content === 'string') {
    return textEncode(content);
  }
  return content;
}

function buildListRefsArgs(prefix: string, limit: number | undefined): string[] {
  const args = ['for-each-ref', '--format=%(refname)'];
  const bound = admitListingLimit(limit);
  if (bound !== null) {
    args.push(`--count=${bound}`);
  }
  args.push(prefix);
  return args;
}

export default class GitTimelineHistoryAdapter extends GraphPersistencePort {
  readonly plumbing: GitPlumbing;
  private readonly _policy: OperationPolicyPort;
  private readonly _retryOptions: OperationPolicyExecuteOptions;
  private readonly _gitCasPersistence: GitPersistenceAdapter;
  private readonly _gitCasGraphReader: GitCasGraphReaderAdapter;
  private readonly _recursiveTreeOidReader: GitRecursiveTreeOidReaderAdapter;
  private readonly _shallow: GitShallowHistory;
  private readonly _shallowFile: GitShallowFile;
  private _closePromise: Promise<void> | null = null;

  constructor({ plumbing, retryOptions = {}, policy }: GitTimelineHistoryAdapterOptions) {
    super();
    if (plumbing === null || plumbing === undefined) {
      throw new AdapterValidationError('plumbing is required');
    }
    this.plumbing = plumbing;
    this._retryOptions = { ...DEFAULT_RETRY_OPTIONS, ...retryOptions };
    this._policy =
      policy ??
      new AlfredOperationPolicyAdapter({
        retryOptions: this._retryOptions,
      });
    this._gitCasPersistence = new GitPersistenceAdapter({
      plumbing,
      policy: createGitCasRetryPolicy(this._policy, this._retryOptions),
    });
    this._recursiveTreeOidReader = new GitRecursiveTreeOidReaderAdapter({
      plumbing,
      policy: this._policy,
      retryOptions: this._retryOptions,
    });
    this._shallowFile = new GitShallowFile({ plumbing: { execute: async (options) => await this._executeWithRetry(options) } });
    this._shallow = new GitShallowHistory({ run: async (options) => await this._executeWithRetry(options), has: async (commit) => await this.nodeExists(commit) });
    this._gitCasGraphReader = new GitCasGraphReaderAdapter({
      persistence: this._gitCasPersistence,
      assertEmptyBlobExists: (oid) => this._assertBlobExistsForEmptyRead(oid),
      treeOidReader: this._recursiveTreeOidReader,
    });
  }

  /** Releases local Git object sessions without changing timeline history. */
  close(): Promise<void> {
    this._closePromise ??= this._gitCasPersistence.close();
    return this._closePromise;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }

  private async _executeWithRetry(options: {
    args: string[];
    input?: string | Buffer;
  }): Promise<string> {
    return await this._policy.execute(() => this.plumbing.execute(options), this._retryOptions);
  }

  /**
   * Distinguishes a legitimate zero-byte blob from a missing object when a
   * blob stream returns no bytes.
   */
  private async _assertBlobExistsForEmptyRead(oid: string): Promise<void> {
    await assertBlobExistsForEmptyRead((args) => this._executeWithRetry({ args }), oid);
  }

  get emptyTree(): string {
    return this.plumbing.emptyTree;
  }

  private async _createCommit(opts: {
    tree: string;
    parents: string[];
    message: string;
    sign: boolean;
  }): Promise<string> {
    for (const p of opts.parents) {
      validateOid(p);
    }
    const parentArgs = opts.parents.flatMap((p) => ['-p', p]);
    const signArgs = opts.sign ? ['-S'] : [];
    const args = ['commit-tree', opts.tree, ...parentArgs, ...signArgs, '-m', opts.message];
    const oid = await this._executeWithRetry({ args });
    return oid.trim();
  }

  async commitNode({ message, parents = [], sign = false }: CommitNodeOptions): Promise<string> {
    return await this._createCommit({ tree: await this.writeTree([]), parents, message, sign });
  }

  async commitNodeWithTree({
    treeOid,
    parents = [],
    message,
    sign = false,
  }: GitTreeCommitOptions): Promise<string> {
    validateOid(treeOid);
    return await this._createCommit({ tree: treeOid, parents, message, sign });
  }

  async showNode(sha: string): Promise<string> {
    validateOid(sha);
    try {
      return await this._executeWithRetry({ args: ['show', '-s', '--format=%B', sha] });
    } catch (raw) {
      throw await this._shallow.explain(sha, wrapGitError(toGitError(raw), { oid: sha }));
    }
  }

  /**
   * The metadata of one commit. At the cut of a shallow clone it names the absent parent, and a
   * read of that parent raises a `ShallowHistoryError` (#1677). In a shallow clone a commit
   * without a printed parent costs one more Git process, which tells the two apart.
   */
  async getNodeInfo(sha: string): Promise<NodeInfo> {
    validateOid(sha);
    const cutBefore = await this._shallowFile.mayExist();
    let info: NodeInfo;
    try {
      info = await readGitCommitNodeInfo((options) => this._executeWithRetry(options), sha);
    } catch (error) {
      throw await this._shallow.explain(sha, error);
    }
    const isEnd = info.parents.length === 0 && (cutBefore || await this._shallowFile.mayExist());
    return isEnd ? { ...info, parents: await this._shallow.storedParents(info.sha) } : info;
  }

  /** The metadata of every commit named, from one `git log`; rejects unless every id is answered (#1228). */
  async getNodeInfos(shas: readonly string[]): Promise<ReadonlyMap<string, NodeInfo>> {
    return await readGitCommitNodeInfos((options) => this._executeWithRetry(options), shas);
  }

  async getCommitTree(sha: string): Promise<string> {
    validateOid(sha);
    try {
      const output = await this._executeWithRetry({ args: ['rev-parse', `${sha}^{tree}`] });
      return output.trim();
    } catch (raw) {
      throw wrapGitError(toGitError(raw), { oid: sha });
    }
  }

  async logNodes({ ref, limit = 50, format, firstParent, stopAt }: LogNodesOptions): Promise<string> {
    validateLogRequest({ ref, limit, stopAt });
    const args = buildLogArgs({
      base: ['log', `-${limit}`],
      ref,
      format,
      firstParent: firstParent ?? false,
      stripNulFormat: false,
      stopAt,
    });
    try {
      return await this._executeWithRetry({ args });
    } catch (raw) {
      throw wrapGitError(toGitError(raw), { ref });
    }
  }

  /** A first-parent log of commit records passes the cut of a shallow clone or raises a `ShallowHistoryError`. */
  async logNodesStream(options: LogNodesOptions): Promise<WarpStream<CommitLogChunk>> {
    const { ref, limit = 1000000, format, firstParent, stopAt } = options;
    validateLogRequest({ ref, limit, stopAt });
    if (firstParent !== true || format !== COMMIT_LOG_FORMAT) {
      return await this._openLog({ ...options, limit });
    }
    return WarpStream.from<CommitLogChunk>(readFirstParentLog({
      ref,
      limit,
      stopAt,
      open: async (from, count) => await this._openLog({ ...options, ref: from, limit: count }),
      mayBeCut: async () => await this._shallowFile.mayExist(),
      storedParents: async (commit) => await this._shallow.storedParents(commit),
      requireParent: async (commit) => { await this.showNode(commit); },
    }));
  }

  private async _openLog({ ref, limit, format, firstParent, stopAt }: LogNodesOptions & { readonly limit: number }): Promise<WarpStream<CommitLogChunk>> {
    const args = buildLogArgs({
      base: ['log', '-z', `-${limit}`],
      ref,
      format,
      firstParent: firstParent ?? false,
      stripNulFormat: true,
      stopAt,
    });
    const rawStream = await this._policy.stream(
      () => this.plumbing.executeStream({ args }),
      this._retryOptions
    );
    return WarpStream.from<CommitLogChunk>(rawStream);
  }

  async writeBlob(content: Uint8Array | string): Promise<string> {
    const oid = await this._gitCasPersistence.writeBlob(toGitCasBlobContent(content));
    return oid.trim();
  }

  async writeTree(entries: string[]): Promise<string> {
    const oid = await this._gitCasPersistence.writeTree(entries);
    return oid.trim();
  }

  async readTree(treeOid: string): Promise<Record<string, Uint8Array>> {
    const oids = await this.readTreeOids(treeOid);
    const files = new Map<string, Uint8Array>();
    const entries = Object.entries(oids);
    const batchSize = 16;
    for (let i = 0; i < entries.length; i += batchSize) {
      const batch = entries.slice(i, i + batchSize);
      const results = await Promise.all(batch.map(async ([path, oid]) => ({
        path, bytes: await this.readBlob(oid),
      })));
      for (const entry of results) {
        files.set(entry.path, entry.bytes);
      }
    }
    return Object.fromEntries(files);
  }

  async readTreeOids(treeOid: string): Promise<Record<string, string>> {
    validateOid(treeOid);
    try {
      return await this._gitCasGraphReader.readTreeOids(treeOid);
    } catch (raw) {
      throw wrapGitError(toGitError(raw), { oid: treeOid });
    }
  }

  async readTreeEntryOid(treeOid: string, path: TreeEntryPath): Promise<TreeEntryProbeResult> {
    return await this._recursiveTreeOidReader.readTreeEntryOid(treeOid, path);
  }

  async readTreeEntryPrefix(
    treeOid: string,
    prefix: TreeEntryPath,
    limit: TreeEntryLimit
  ): Promise<TreeEntryPrefixBatch> {
    return await this._recursiveTreeOidReader.readTreeEntryPrefix(treeOid, prefix, limit);
  }

  /** The entries of one tree object, read through the long-lived object session and cached by id. */
  async readTreeObjectEntries(treeOid: string): Promise<readonly GitTreeObjectEntry[]> {
    validateOid(treeOid);
    try {
      return await this._gitCasPersistence.readTree(treeOid);
    } catch (raw) {
      throw wrapGitError(toGitError(raw), { oid: treeOid });
    }
  }

  async readBlob(oid: string): Promise<Uint8Array> {
    validateOid(oid);
    try {
      return await this._gitCasGraphReader.readBlob(oid);
    } catch (raw) {
      throw wrapGitError(toGitError(raw), { oid });
    }
  }

  async readObjectType(oid: string): Promise<string> {
    validateOid(oid);
    try {
      return (await this._executeWithRetry({ args: ['cat-file', '-t', oid] })).trim();
    } catch (raw) {
      throw wrapGitError(toGitError(raw), { oid });
    }
  }

  async updateRef(ref: string, oid: string): Promise<void> {
    validateRef(ref);
    validateOid(oid);
    try {
      await this._executeWithRetry({ args: ['update-ref', ref, oid] });
    } catch (raw) {
      throw wrapGitError(toGitError(raw), { ref, oid });
    }
  }

  async readRef(ref: string): Promise<string | null> {
    validateRef(ref);
    try {
      const oid = await this._executeWithRetry({ args: ['rev-parse', '--verify', '--quiet', ref] });
      return oid.trim();
    } catch (raw) {
      const err = toGitError(raw);
      if (getExitCode(err) === 1) {
        return null;
      }
      if (isDanglingObjectError(err)) {
        return null;
      }
      throw wrapGitError(err, { ref });
    }
  }

  async compareAndSwapRef(ref: string, newOid: string, expectedOid: string | null): Promise<void> {
    validateRef(ref);
    validateOid(newOid);
    // Git's empty old value requires absence in either repository object format.
    const oldArg = expectedOid ?? '';
    if (expectedOid !== null && expectedOid !== undefined) {
      validateOid(expectedOid);
    }
    // Direct call — CAS failures must NOT be retried.
    try {
      await this.plumbing.execute({ args: ['update-ref', ref, newOid, oldArg] });
    } catch (raw) {
      throw wrapGitError(toGitError(raw), { ref, oid: newOid });
    }
  }

  async compareAndDeleteRef(ref: string, expectedOid: string): Promise<boolean> {
    validateRef(ref);
    validateOid(expectedOid);
    try {
      await this.plumbing.execute({ args: ['update-ref', '-d', ref, expectedOid] });
      return true;
    } catch (raw) {
      if (await this.readRef(ref) !== expectedOid) {
        return false;
      }
      throw wrapGitError(toGitError(raw), { ref, oid: expectedOid });
    }
  }

  async deleteRef(ref: string): Promise<void> {
    validateRef(ref);
    try {
      await this._executeWithRetry({ args: ['update-ref', '-d', ref] });
    } catch (raw) {
      throw wrapGitError(toGitError(raw), { ref });
    }
  }

  async nodeExists(sha: string): Promise<boolean> {
    validateOid(sha);
    try {
      await this._executeWithRetry({ args: ['cat-file', '-e', sha] });
      return true;
    } catch (raw) {
      if (getExitCode(toGitError(raw)) === 1) {
        return false;
      }
      throw raw;
    }
  }

  async listRefs(prefix: string, options?: ListRefsOptions): Promise<string[]> {
    validateRef(prefix);
    const args = buildListRefsArgs(prefix, options?.limit);
    let output: string;
    try {
      output = await this._executeWithRetry({ args });
    } catch (raw) {
      throw wrapGitError(toGitError(raw), { ref: prefix });
    }
    return output.split('\n').filter((line) => line.trim() !== '');
  }

  /** Every ref under `prefix` with the object it points at, from one `for-each-ref`, optionally bounded (#1484). */
  async readRefTargets(
    prefix: string,
    options?: RefTargetsOptions,
  ): Promise<ReadonlyMap<string, string>> {
    validateRef(prefix);
    const maxEntries = validateRefListingMaxEntries(options?.maxEntries);
    if (maxEntries === 0) { return new Map(); }
    let output: string;
    try {
      output = await this._executeWithRetry({ args: refTargetListingArgs(prefix, maxEntries) });
    } catch (raw) {
      throw wrapGitError(toGitError(raw), { ref: prefix });
    }
    return parseRefTargetListing(output, prefix);
  }

  async ping(): Promise<PingResult> {
    const start = Date.now();
    try {
      await this._executeWithRetry({ args: ['rev-parse', '--is-inside-work-tree'] });
      return { ok: true, latencyMs: Date.now() - start };
    } catch {
      return { ok: false, latencyMs: Date.now() - start };
    }
  }

  async countNodes(ref: string): Promise<number> {
    validateRef(ref);
    try {
      const output = await this._executeWithRetry({ args: ['rev-list', '--count', ref] });
      return parseInt(output.trim(), 10);
    } catch (raw) {
      throw wrapGitError(toGitError(raw), { ref });
    }
  }

  async isAncestor(potentialAncestor: string, descendant: string): Promise<boolean> {
    validateOid(potentialAncestor);
    validateOid(descendant);
    try {
      await this._executeWithRetry({
        args: ['merge-base', '--is-ancestor', potentialAncestor, descendant],
      });
      return true;
    } catch (raw) {
      if (await this._isAncestorPastCuts(potentialAncestor, descendant)) {
        return true;
      }
      if (getExitCode(toGitError(raw)) === 1) {
        return false;
      }
      throw raw;
    }
  }

  /**
   * Checks a "no" that Git can give because the history of `descendant` is cut (#1677): it goes
   * on below each cut whose parent the repository holds, and refuses at one whose parent is
   * absent. The "no" stands there when `descendant` is itself an ancestor, because history has
   * no cycle.
   */
  private async _isAncestorPastCuts(potentialAncestor: string, descendant: string): Promise<boolean> {
    const walk = this._shallow.pastCuts(descendant);
    let next = await walk.next();
    while (next.done !== true) {
      if (await this._reaches(next.value, potentialAncestor)) {
        return true;
      }
      next = await walk.next();
    }
    if (next.value !== null && !(await this._reaches(potentialAncestor, descendant))) {
      throw await this._shallow.refusal(next.value);
    }
    return false;
  }

  /** The refusal that a walk of a writer of `graphName` meets, or null when each history is whole (#1677). */
  async writerHistoryCut(graphName: string): Promise<ShallowHistoryError | null> {
    const cut = await this._shallow.cutBelow(`--glob=${buildWritersPrefix(graphName)}*`);
    return cut === null ? null : await this._shallow.refusal(cut);
  }

  private async _reaches(tip: string, ancestor: string): Promise<boolean> {
    try {
      await this._executeWithRetry({ args: ['merge-base', '--is-ancestor', ancestor, tip] });
      return true;
    } catch {
      return false;
    }
  }

  async configGet(key: string): Promise<string | null> {
    validateConfigKey(key);
    try {
      const value = await this._executeWithRetry({ args: ['config', '--get', key] });
      return value.replace(/\n$/, '');
    } catch (raw) {
      if (this._isConfigKeyNotFound(toGitError(raw))) {
        return null;
      }
      throw raw;
    }
  }

  async configSet(key: string, value: string): Promise<void> {
    validateConfigKey(key);
    if (typeof value !== 'string') {
      throw new AdapterValidationError('Config value must be a string');
    }
    await this._executeWithRetry({ args: ['config', key, value] });
  }
  private _isConfigKeyNotFound(err: GitError): boolean {
    return getExitCode(err) === 1;
  }
}
