import WarpError from '../errors/WarpError.ts';
import { MAX_WRITER_ID_LENGTH } from '../utils/RefLayout.ts';

/** Entropy drawn per clone-local replica identifier: 16 bytes = 128 bits = 32 lowercase hex characters. */
export const REPLICA_ID_ENTROPY_BYTES = 16;

/** Exact character length of a 128-bit lowercase hexadecimal replica identifier. */
export const REPLICA_ID_LENGTH = 32;

/** Separator joining the Git-safe encoded actor slug and the replica identifier. */
export const REPLICA_SEPARATOR = '--';

/** Maximum character length of the encoded actor slug so `<slug>--<replica>` stays within `MAX_WRITER_ID_LENGTH`. */
export const MAX_ACTOR_SLUG_LENGTH = MAX_WRITER_ID_LENGTH - REPLICA_SEPARATOR.length - REPLICA_ID_LENGTH;

/** Encodes an actor label into a reversible Git-safe slug of at most 30 `[a-z0-9._-]` characters. */
export function encodeActorSlug(_actor: string): string {
  throw new WarpError('encodeActorSlug is not implemented yet', 'E_NOT_IMPLEMENTED');
}

/** Decodes a canonical Git-safe actor slug back into its exact original actor string. */
export function decodeActorSlug(_slug: string): string {
  throw new WarpError('decodeActorSlug is not implemented yet', 'E_NOT_IMPLEMENTED');
}

/**
 * Validated clone-local writer identity pairing a caller-supplied actor label
 * with a persistent 128-bit replica identifier and its canonical Git-safe ref segment (#1452).
 */
export default class ReplicaIdentity {
  readonly actor: string;
  readonly replica: string;
  readonly writer: string;

  constructor(fields: { readonly actor: string; readonly replica: string }) {
    this.actor = fields.actor;
    this.replica = fields.replica;
    this.writer = '';
    throw new WarpError('ReplicaIdentity is not implemented yet', 'E_NOT_IMPLEMENTED');
  }

  /** Constructs a validated `ReplicaIdentity` from an actor label and 32-hex replica ID. */
  static create(actor: string, replica: string): ReplicaIdentity {
    return new ReplicaIdentity({ actor, replica });
  }

  /** Validates that `actor` can be encoded into a Git-safe actor slug within `MAX_ACTOR_SLUG_LENGTH`. */
  static validateActor(actor: string): void {
    encodeActorSlug(actor);
  }

  /** Validates that `replica` is a 32-character lowercase hexadecimal string. */
  static validateReplica(_replica: string): void {
    throw new WarpError('ReplicaIdentity.validateReplica is not implemented yet', 'E_NOT_IMPLEMENTED');
  }

  /** Encodes an actor label into its canonical Git-safe slug. */
  static encodeActorSlug(actor: string): string {
    return encodeActorSlug(actor);
  }

  /** Decodes a canonical Git-safe actor slug back into its actor label. */
  static decodeActorSlug(slug: string): string {
    return decodeActorSlug(slug);
  }

  /**
   * Parses a canonical `<encodedActor>--<replica>` writer ID back into a `ReplicaIdentity`,
   * or returns `null` for legacy explicit writer IDs without a replica suffix.
   */
  static parseWriterId(_writerId: string): ReplicaIdentity | null {
    throw new WarpError('ReplicaIdentity.parseWriterId is not implemented yet', 'E_NOT_IMPLEMENTED');
  }
}
