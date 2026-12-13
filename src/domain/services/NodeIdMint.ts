import WarpError from '../errors/WarpError.ts';
import { drawEntropy } from '../utils/EntropyDraw.ts';
import { hexEncode } from '../utils/bytes.ts';
import type RandomPort from '../../ports/RandomPort.ts';

/** Entropy drawn per minted node identifier: 16 bytes = 128 bits = 32 lowercase hex characters. */
export const NODE_ID_ENTROPY_BYTES = 16;

const RANDOM_PORT_CODE = 'E_WARP_ID_RANDOM';
const PREFIX_CODE = 'E_WARP_ID_PREFIX';

/** Any ASCII or Unicode whitespace character, or ASCII/Unicode control character (C0, DEL, C1). */
const FORBIDDEN_WHITESPACE_OR_CONTROL = /[\s\p{Cc}]/u;

/** Delimiter `:` and Git ref-format forbidden characters (`~`, `^`, `?`, `*`, `[`, `\`). */
const FORBIDDEN_REF_CHARS = /[:~^?*[\]\\]/u;

/** Git ref-format forbidden sequences (`..`, `@{`, `//`). */
const FORBIDDEN_REF_SEQUENCES = /\.\.|@\{|\/\//u;

/**
 * Mints opaque, optionally prefixed node identifiers using an injected `RandomPort` (#1450).
 */
export default class NodeIdMint {
  readonly #random: RandomPort;

  /** Creates a mint backed by `random`, failing before any minting if the port is missing or invalid. */
  constructor(random: RandomPort) {
    assertRandomPort(random);
    this.#random = random;
    Object.freeze(this);
  }

  /** Mints a 128-bit lowercase hexadecimal node identifier, optionally prefixed as `<prefix>:<token>`. */
  mint(prefix?: string): string {
    if (prefix !== undefined) {
      assertValidPrefix(prefix);
    }
    const token = hexEncode(drawEntropy(this.#random, NODE_ID_ENTROPY_BYTES));
    return prefix === undefined ? token : `${prefix}:${token}`;
  }
}

/** Ensures `random` is a non-null object exposing a `randomBytes` function. */
function assertRandomPort(random: RandomPort): void {
  if (typeof random !== 'object' || random === null || typeof random.randomBytes !== 'function') {
    throw new WarpError('NodeIdMint requires a RandomPort with a randomBytes function', RANDOM_PORT_CODE);
  }
}

/** Validates an optional node-id prefix against delimiter, whitespace, control, and Git-ref rules. */
function assertValidPrefix(prefix: string): void {
  assertNonEmptyWellFormedString(prefix);
  assertAllowedPrefixCharacters(prefix);
  assertValidRefPath(prefix);
}

/** Rejects non-string, empty, or lone-surrogate prefixes. */
function assertNonEmptyWellFormedString(prefix: string): void {
  if (typeof prefix !== 'string' || prefix.length === 0 || !prefix.isWellFormed()) {
    throw new WarpError('Node id prefix must be a non-empty well-formed string', PREFIX_CODE);
  }
}

/** Rejects whitespace, control characters, delimiter `:`, and Git-ref-breaking characters or sequences. */
function assertAllowedPrefixCharacters(prefix: string): void {
  if (FORBIDDEN_WHITESPACE_OR_CONTROL.test(prefix)) {
    throw new WarpError('Node id prefix must not contain whitespace or control characters', PREFIX_CODE);
  }
  if (FORBIDDEN_REF_CHARS.test(prefix) || FORBIDDEN_REF_SEQUENCES.test(prefix)) {
    throw new WarpError('Node id prefix contains characters or sequences forbidden in Git refs', PREFIX_CODE);
  }
}

/** Rejects prefixes that break Git ref path boundary or `.lock` segment rules. */
function assertValidRefPath(prefix: string): void {
  if (prefix === '@' || prefix.endsWith('.')) {
    throw new WarpError('Node id prefix must not be "@" or end with "."', PREFIX_CODE);
  }
  for (const segment of prefix.split('/')) {
    if (isInvalidRefSegment(segment)) {
      throw new WarpError('Node id prefix violates Git ref segment rules', PREFIX_CODE);
    }
  }
}

/** True when a `/`-delimited segment is empty, begins with `.`, or ends with `.lock`. */
function isInvalidRefSegment(segment: string): boolean {
  return segment.length === 0 || segment.startsWith('.') || segment.endsWith('.lock');
}
