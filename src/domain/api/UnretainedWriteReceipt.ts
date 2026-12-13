import type ReplicaIdentity from './ReplicaIdentity.ts';
import type WriteAdmission from './WriteAdmission.ts';
import type WriteOccurrence from './WriteOccurrence.ts';
import type WritePublication from './WritePublication.ts';
import { resolveWriteReceiptIdentity } from './WriteReceiptIdentity.ts';

/** Published, but its retention did not complete. This is not an unapplied write: do not submit it again. */
export default class UnretainedWriteReceipt {
  readonly operation: 'write' = 'write';
  readonly publicationStatus: 'published' = 'published';
  readonly graph: string;
  readonly writer: string;
  readonly actor: string;
  readonly replica: string | null;
  readonly writerIdentity: ReplicaIdentity | null;
  readonly outcome: WriteAdmission;
  readonly occurrences: readonly WriteOccurrence[];
  readonly publication: WritePublication;
  /** Why no Coordinate was issued. */
  readonly retention: string;
  /** Names the attempt for `AuthoredWarp.reconcile`, which may still retain it. Null: it never can be. */
  readonly attempt: string | null;

  constructor(fields: {
    readonly graph: string;
    readonly writer: string;
    readonly actor?: string;
    readonly replica?: string | null;
    readonly writerIdentity?: ReplicaIdentity | null;
    readonly outcome: WriteAdmission;
    readonly occurrences: readonly WriteOccurrence[];
    readonly publication: WritePublication;
    readonly retention: string;
    readonly attempt: string | null;
  }) {
    this.graph = fields.graph;
    this.writer = fields.writer;
    const identity = resolveWriteReceiptIdentity(fields);
    this.writerIdentity = identity.writerIdentity;
    this.actor = identity.actor;
    this.replica = identity.replica;
    this.outcome = fields.outcome;
    this.occurrences = Object.freeze([...fields.occurrences]);
    this.publication = fields.publication;
    this.retention = fields.retention;
    this.attempt = fields.attempt;
    Object.freeze(this);
  }
}
