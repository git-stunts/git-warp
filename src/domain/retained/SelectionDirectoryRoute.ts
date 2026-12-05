import RouteKey, { ROUTE_KEY_BITS } from '../orset/route/RouteKey.ts';
import { FIELD_SEPARATOR } from '../services/KeyCodec.ts';
import type OrdinalChunk from './OrdinalChunk.ts';

export const DIRECTORY_DIGIT_BITS = 2;
export const DIRECTORY_RADIX = 2 ** DIRECTORY_DIGIT_BITS;
const DIGITS_PER_BYTE = 4;
const HASH_DEPTH = ROUTE_KEY_BITS / DIRECTORY_DIGIT_BITS;
// A canonical mint is at most 64 writer bytes, 64 strand bytes and 6 sigil bytes.
const MAX_MINT_BYTES = 134;
const ORDINAL_BYTES = 7;
const IDENTITY_DEPTH = (MAX_MINT_BYTES + 1 + ORDINAL_BYTES * 2) * DIGITS_PER_BYTE;

export type SelectionDirectoryOrder = 'hash' | 'ordinal';

/** A finite radix-4 route to an occupied chunk. */
export default class SelectionDirectoryRoute {
  /** The route of a chunk, starting with its hash unless this is the ordered view. */
  static of(chunk: OrdinalChunk, order: SelectionDirectoryOrder): string {
    const { kind, writerId, index: segment } = chunk.segment;
    const ordinal = identity(writerId, segment, chunk.index);
    if (order === 'ordinal') {
      return ordinal;
    }
    const hash = RouteKey.fromElement(['selection-directory-route', kind, writerId, String(segment), String(chunk.index)].join(FIELD_SEPARATOR));
    return Array.from({ length: HASH_DEPTH }, (_digit, depth) => String(hash.nibbleAt(depth, DIRECTORY_DIGIT_BITS))).join('') + ordinal;
  }

  /** Maximum depth of a persisted node, including the identity suffix at full hash depth. */
  static maxDepth(order: SelectionDirectoryOrder): number {
    return order === 'hash' ? HASH_DEPTH + IDENTITY_DEPTH : IDENTITY_DEPTH;
  }
}

// The terminator precedes all mint characters. Big-endian unsigned numbers then
// preserve segment and counter order when two entries have the same mint.
function identity(writer: string, segment: number, chunk: number): string {
  const mint = Array.from(writer, (character) => digits(character.charCodeAt(0), DIGITS_PER_BYTE)).join('');
  return mint + digits(0, DIGITS_PER_BYTE) + digits(segment, ORDINAL_BYTES * DIGITS_PER_BYTE) + digits(chunk, ORDINAL_BYTES * DIGITS_PER_BYTE);
}

function digits(value: number, width: number): string {
  return value.toString(DIRECTORY_RADIX).padStart(width, '0');
}
