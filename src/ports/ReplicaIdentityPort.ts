import type ReplicaIdentity from '../domain/api/ReplicaIdentity.ts';

/** Inputs for resolving a clone-local writer identity before a write or recovery call. */
export type ResolveReplicaIdentityOptions = {
  readonly graph: string;
  readonly actor: string;
  readonly fenceDivergence: boolean;
};

/** Inputs for recording a locally published writer tip in the clone-local divergence fence. */
export type RecordPublishedTipOptions = {
  readonly graph: string;
  readonly writer: string;
  readonly tipSha: string;
};

/**
 * Port for resolving persistent clone-local replica identities and recording published tips (#1452).
 * Implementations store replica state in per-worktree/bare storage outside Git branch history.
 */
export default interface ReplicaIdentityPort {
  resolveForWrite(options: ResolveReplicaIdentityOptions): Promise<ReplicaIdentity>;
  recordPublishedTip(options: RecordPublishedTipOptions): Promise<void>;
}
