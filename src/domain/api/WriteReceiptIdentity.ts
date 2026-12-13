import IndeterminateWriteReceipt from './IndeterminateWriteReceipt.ts';
import type ReplicaIdentity from './ReplicaIdentity.ts';
import RetainedWriteReceipt from './RetainedWriteReceipt.ts';
import UnpublishedWriteReceipt from './UnpublishedWriteReceipt.ts';
import UnretainedWriteReceipt from './UnretainedWriteReceipt.ts';
import type { WriteReceipt } from './WriteReceipt.ts';

/** Optional authorship and replica metadata accepted by write receipt constructors (#1452). */
export type WriteReceiptIdentityInput = {
  readonly writer: string;
  readonly actor?: string;
  readonly replica?: string | null;
  readonly writerIdentity?: ReplicaIdentity | null;
};

/** Resolved authorship and replica metadata exposed on every write receipt (#1452). */
export type WriteReceiptIdentityFields = {
  readonly actor: string;
  readonly replica: string | null;
  readonly writerIdentity: ReplicaIdentity | null;
};

/** Resolves normalized `{ actor, replica, writerIdentity }` metadata for a write receipt. */
export function resolveWriteReceiptIdentity(fields: WriteReceiptIdentityInput): WriteReceiptIdentityFields {
  const writerIdentity = fields.writerIdentity ?? null;
  return {
    actor: resolveReceiptActor(fields.actor, writerIdentity, fields.writer),
    replica: resolveReceiptReplica(fields.replica, writerIdentity),
    writerIdentity,
  };
}

/** Returns the published commit SHA carried by a write receipt, or `null` when none was published/verified. */
export function publishedTipOfReceipt(receipt: WriteReceipt): string | null {
  if (receipt instanceof RetainedWriteReceipt || receipt instanceof UnretainedWriteReceipt) {
    return receipt.publication.toString();
  }
  if (receipt instanceof IndeterminateWriteReceipt) {
    return receipt.publication === null ? null : receipt.publication.toString();
  }
  return null;
}

/** Rebuilds a frozen write receipt carrying structured `{ actor, replica, writerIdentity }` metadata. */
export function attachReplicaIdentityToReceipt(receipt: WriteReceipt, identity: ReplicaIdentity): WriteReceipt {
  const meta = { actor: identity.actor, replica: identity.replica, writerIdentity: identity };
  if (receipt instanceof RetainedWriteReceipt) {
    return new RetainedWriteReceipt({ ...meta, graph: receipt.graph, writer: receipt.writer, outcome: receipt.outcome, occurrences: receipt.occurrences, publication: receipt.publication, coordinate: receipt.coordinate });
  }
  if (receipt instanceof UnretainedWriteReceipt) {
    return new UnretainedWriteReceipt({ ...meta, graph: receipt.graph, writer: receipt.writer, outcome: receipt.outcome, occurrences: receipt.occurrences, publication: receipt.publication, retention: receipt.retention, attempt: receipt.attempt });
  }
  if (receipt instanceof UnpublishedWriteReceipt) {
    return new UnpublishedWriteReceipt({ ...meta, graph: receipt.graph, writer: receipt.writer, cause: receipt.cause, repairHints: receipt.repairHints });
  }
  return new IndeterminateWriteReceipt({ ...meta, graph: receipt.graph, writer: receipt.writer, attempt: receipt.attempt, requirement: receipt.requirement, publication: receipt.publication });
}

function resolveReceiptActor(
  actor: string | undefined,
  writerIdentity: ReplicaIdentity | null,
  writer: string,
): string {
  if (actor !== undefined) {
    return actor;
  }
  return writerIdentity === null ? writer : writerIdentity.actor;
}

function resolveReceiptReplica(
  replica: string | null | undefined,
  writerIdentity: ReplicaIdentity | null,
): string | null {
  if (replica !== undefined) {
    return replica;
  }
  return writerIdentity === null ? null : writerIdentity.replica;
}
