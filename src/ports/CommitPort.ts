import type WarpStream from '../domain/stream/WarpStream.ts';

/**
 * Port for Git commit operations.
 *
 * Defines the contract for creating, reading, and querying Git commits.
 * This is one of five focused ports extracted from GraphPersistencePort.
 *
 * The log-stream surface speaks the repo's portable
 * `WarpStream<Uint8Array | string>` abstraction — NOT `node:stream`.
 * Adapters bridge their native stream (Node `Readable`, in-memory
 * arrays, etc.) into a `WarpStream` at the boundary. See cycle
 * `docs/design/0025D-import-law/import-law.md`.
 *
 * @see GraphPersistencePort - Composite port implementing all five focused ports
 */

/** Chunk type yielded by `logNodesStream`. Byte chunks for native git
 *  subprocess output; string chunks for in-memory formatted records.
 *  `GitLogParser` accepts either. */
export type CommitLogChunk = Uint8Array | string;

export interface CommitNodeOptions {
  message: string;
  parents?: string[];
  sign?: boolean;
}

export interface LogNodesOptions {
  ref: string;
  limit?: number;
  format?: string;
  /** Follow only first parents, excluding side branches of any merge. */
  firstParent?: boolean;
  /**
   * Exclude this commit and everything reachable from it, bounding the read to
   * the range `stopAt..ref`. A chain reader that stops walking at a known
   * boundary must also stop *reading* there, or it pays for history it will
   * never visit.
   */
  stopAt?: string;
}

export interface NodeInfo {
  sha: string;
  message: string;
  author: string;
  date: string;
  parents: string[];
}

export interface PingResult {
  ok: boolean;
  latencyMs: number;
}

/** Port for Git commit operations. */
export default abstract class CommitPort {
  /** Creates a commit pointing to the empty tree. */
  abstract commitNode(_options: CommitNodeOptions): Promise<string>;

  /** Retrieves the raw commit message for a given SHA. */
  abstract showNode(_sha: string): Promise<string>;

  /** Gets full commit metadata for a node. */
  abstract getNodeInfo(_sha: string): Promise<NodeInfo>;

  /**
   * Gets the metadata of every commit named, from one read (#1228). The answer holds, for
   * each id, what `getNodeInfo` answers for it. Rejects when any id cannot be answered;
   * the caller then reads id by id to learn which one, and why.
   */
  abstract getNodeInfos(_shas: readonly string[]): Promise<ReadonlyMap<string, NodeInfo>>;

  /** Returns raw git log output for a ref. */
  abstract logNodes(_options: LogNodesOptions): Promise<string>;

  /** Streams git log output for a ref. */
  abstract logNodesStream(_options: LogNodesOptions): Promise<WarpStream<CommitLogChunk>>;

  /** Counts nodes reachable from a ref without loading them into memory. */
  abstract countNodes(_ref: string): Promise<number>;

  /** Checks whether a commit exists in the repository. */
  abstract nodeExists(_sha: string): Promise<boolean>;

  /** Pings the repository to verify accessibility. */
  abstract ping(): Promise<PingResult>;
}
