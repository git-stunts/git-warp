import type ReplicaIdentity from './ReplicaIdentity.ts';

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
