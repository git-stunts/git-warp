import WarpError from '../errors/WarpError.ts';
import { textEncode } from '../utils/bytes.ts';
import { MAX_WRITER_ID_LENGTH, validateWriterId } from '../utils/RefLayout.ts';

/** Entropy drawn per clone-local replica identifier: 16 bytes = 128 bits = 32 lowercase hex characters. */
export const REPLICA_ID_ENTROPY_BYTES = 16;

/** Exact character length of a 128-bit lowercase hexadecimal replica identifier. */
export const REPLICA_ID_LENGTH = 32;

/** Separator joining the Git-safe encoded actor slug and the replica identifier. */
export const REPLICA_SEPARATOR = '--';

/** Maximum character length of the encoded actor slug so `<slug>--<replica>` stays within `MAX_WRITER_ID_LENGTH`. */
export const MAX_ACTOR_SLUG_LENGTH = MAX_WRITER_ID_LENGTH - REPLICA_SEPARATOR.length - REPLICA_ID_LENGTH;

const INVALID_WRITER_ID_CODE = 'E_INVALID_WRITER_ID';
const REPLICA_ID_PATTERN = /^[0-9a-f]{32}$/u;
const SLUG_CHAR_PATTERN = /^[a-z0-9._-]+$/u;
const LOWER_HEX_BYTE_PATTERN = /^[0-9a-f]{2}$/u;
const FATAL_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const ASCII_ZERO = 0x30;
const ASCII_NINE = 0x39;
const ASCII_LOWER_A = 0x61;
const ASCII_LOWER_Z = 0x7a;
const ASCII_DOT = 0x2e;
const ASCII_HYPHEN = 0x2d;
const ASCII_CONTROL_MAX = 0x1f;
const ASCII_DEL = 0x7f;

function invalidWriterId(message: string): WarpError {
  return new WarpError(message, INVALID_WRITER_ID_CODE);
}

function assertValidActorString(actor: string): void {
  if (typeof actor !== 'string' || actor.length === 0) {
    throw invalidWriterId('Invalid actor: must be a non-empty string');
  }
  if (!actor.isWellFormed()) {
    throw invalidWriterId('Invalid actor: must be a well-formed UTF-16 string');
  }
}

function assertNotControlByte(byte: number): void {
  if (byte <= ASCII_CONTROL_MAX || byte === ASCII_DEL) {
    throw invalidWriterId('Invalid actor: ASCII control characters are not permitted');
  }
}

function isLowerAlnum(byte: number): boolean {
  const isDigit = byte >= ASCII_ZERO && byte <= ASCII_NINE;
  const isLower = byte >= ASCII_LOWER_A && byte <= ASCII_LOWER_Z;
  return isDigit || isLower;
}

function isInteriorSafePunctuation(bytes: Uint8Array, index: number, byte: number): boolean {
  if (byte !== ASCII_DOT && byte !== ASCII_HYPHEN) {
    return false;
  }
  const interior = index > 0 && index < bytes.length - 1;
  return interior && bytes[index - 1] !== byte;
}

function encodeActorByte(bytes: Uint8Array, index: number, byte: number): string {
  assertNotControlByte(byte);
  if (isLowerAlnum(byte) || isInteriorSafePunctuation(bytes, index, byte)) {
    return String.fromCharCode(byte);
  }
  return `_${byte.toString(16).padStart(2, '0')}`;
}

/** Encodes an actor label into a reversible Git-safe slug of at most 30 `[a-z0-9._-]` characters. */
export function encodeActorSlug(actor: string): string {
  assertValidActorString(actor);
  const bytes = textEncode(actor);
  let slug = '';
  for (const [index, byte] of bytes.entries()) {
    slug += encodeActorByte(bytes, index, byte);
  }
  if (slug.length > MAX_ACTOR_SLUG_LENGTH) {
    throw invalidWriterId(
      `Invalid actor: encoded slug length ${slug.length} exceeds maximum of ${MAX_ACTOR_SLUG_LENGTH}`,
    );
  }
  return slug;
}

function assertValidSlugSyntax(slug: string): void {
  if (typeof slug !== 'string' || slug.length === 0 || slug.length > MAX_ACTOR_SLUG_LENGTH) {
    throw invalidWriterId('Invalid actor slug: length out of bounds');
  }
  if (!SLUG_CHAR_PATTERN.test(slug)) {
    throw invalidWriterId('Invalid actor slug: contains characters outside [a-z0-9._-]');
  }
}

function readEscapedByte(slug: string, index: number): number {
  const hex = slug.slice(index + 1, index + 3);
  if (!LOWER_HEX_BYTE_PATTERN.test(hex)) {
    throw invalidWriterId('Invalid actor slug: malformed hex escape');
  }
  return Number.parseInt(hex, 16);
}

function decodeSlugBytes(slug: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < slug.length;) {
    if (slug[i] === '_') {
      out.push(readEscapedByte(slug, i));
      i += 3;
    } else {
      out.push(slug.charCodeAt(i));
      i += 1;
    }
  }
  return Uint8Array.from(out);
}

function decodeStrictUtf8(bytes: Uint8Array): string {
  try {
    return FATAL_UTF8_DECODER.decode(bytes);
  } catch {
    throw invalidWriterId('Invalid actor slug: decoded bytes are not valid UTF-8');
  }
}

/** Decodes a canonical Git-safe actor slug back into its exact original actor string. */
export function decodeActorSlug(slug: string): string {
  assertValidSlugSyntax(slug);
  const actor = decodeStrictUtf8(decodeSlugBytes(slug));
  if (encodeActorSlug(actor) !== slug) {
    throw invalidWriterId('Invalid actor slug: encoding is not canonical');
  }
  return actor;
}

function assertValidReplica(replica: string): void {
  if (typeof replica !== 'string' || !REPLICA_ID_PATTERN.test(replica)) {
    throw invalidWriterId('Invalid replica ID: expected 32 lowercase hexadecimal characters');
  }
}

function isCandidateWriterId(writerId: string): boolean {
  return typeof writerId === 'string' && writerId.length > 0 && writerId.length <= MAX_WRITER_ID_LENGTH;
}

function findUniqueSeparator(writerId: string): number {
  const sepIndex = writerId.indexOf(REPLICA_SEPARATOR);
  if (sepIndex <= 0) {
    return -1;
  }
  return writerId.indexOf(REPLICA_SEPARATOR, sepIndex + REPLICA_SEPARATOR.length) === -1 ? sepIndex : -1;
}

function splitReplicaWriterId(writerId: string): { readonly slug: string; readonly replica: string } | null {
  if (!isCandidateWriterId(writerId)) {
    return null;
  }
  const sepIndex = findUniqueSeparator(writerId);
  if (sepIndex < 0) {
    return null;
  }
  const replica = writerId.slice(sepIndex + REPLICA_SEPARATOR.length);
  return REPLICA_ID_PATTERN.test(replica) ? { slug: writerId.slice(0, sepIndex), replica } : null;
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
    const slug = encodeActorSlug(fields.actor);
    assertValidReplica(fields.replica);
    const writer = `${slug}${REPLICA_SEPARATOR}${fields.replica}`;
    validateWriterId(writer);
    this.actor = fields.actor;
    this.replica = fields.replica;
    this.writer = writer;
    Object.freeze(this);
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
  static validateReplica(replica: string): void {
    assertValidReplica(replica);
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
  static parseWriterId(writerId: string): ReplicaIdentity | null {
    const parts = splitReplicaWriterId(writerId);
    if (parts === null) {
      return null;
    }
    try {
      return new ReplicaIdentity({ actor: decodeActorSlug(parts.slug), replica: parts.replica });
    } catch {
      return null;
    }
  }
}
