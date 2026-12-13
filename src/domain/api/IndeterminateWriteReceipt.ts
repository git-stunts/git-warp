import type ReplicaIdentity from './ReplicaIdentity.ts';
import type WritePublication from './WritePublication.ts';
import { resolveWriteReceiptIdentity } from './WriteReceiptIdentity.ts';

/**
 * The outcome is not known, so this is not permission to retry. `AuthoredWarp.reconcile` asks
 * again from the attempt's actual evidence. It usually stays unresolved until a different write
 * by this writer shows what happened, or until custody's settlement can be read again.
 */
export default class IndeterminateWriteReceipt {
  readonly operation: 'write' = 'write';
  /** `'published'` when `publication` is chain-verified; unverified otherwise. */
  readonly publicationStatus: 'published' | 'unknown'; // nosemgrep: ts-no-unknown-outside-adapters -- semantic value
  readonly graph: string;
  readonly writer: string;
  readonly actor: string;
  readonly replica: string | null;
  readonly writerIdentity: ReplicaIdentity | null;
  /** Opaque evidence naming the attempt. */
  readonly attempt: string;
  /**
   * What must become known first, such as `publication-unresolved`. With
   * `publication-walk-exhausted` nothing more can become known yet: see `AuthoredWarp.reconcile`.
   */
  readonly requirement: string;
  /**
   * The commit of this attempt, set only when the writer's chain verified it: the commit names
   * this attempt and follows its predecessor. The write published, but its settlement is not known,
   * so this receipt carries no races and is not a final outcome. Null: publication is not verified.
   */
  readonly publication: WritePublication | null;

  constructor(fields: {
    readonly graph: string;
    readonly writer: string;
    readonly actor?: string;
    readonly replica?: string | null;
    readonly writerIdentity?: ReplicaIdentity | null;
    readonly attempt: string;
    readonly requirement: string;
    readonly publication?: WritePublication | null;
  }) {
    this.graph = fields.graph;
    this.writer = fields.writer;
    const identity = resolveWriteReceiptIdentity(fields);
    this.writerIdentity = identity.writerIdentity;
    this.actor = identity.actor;
    this.replica = identity.replica;
    this.attempt = fields.attempt;
    this.requirement = fields.requirement;
    this.publication = fields.publication ?? null;
    this.publicationStatus = this.publication === null ? 'unknown' : 'published'; // nosemgrep: ts-no-unknown-outside-adapters -- semantic value
    Object.freeze(this);
  }
}
