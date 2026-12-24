/**
 * @fileoverview CBOR Codec with Canonical/Deterministic Encoding.
 *
 * This module wraps the `cbor-x` library to provide **canonical CBOR encoding**
 * for WARP graph patches. Canonical encoding is critical for WARP's content-addressed
 * storage model: the same logical patch must always produce identical bytes so that
 * Git SHA comparisons work correctly.
 *
 * ## Why Canonical Encoding Matters
 *
 * WARP stores patches as Git commits where the commit message contains CBOR-encoded
 * patch data. Git identifies commits by SHA-256 hash of their content. If the same
 * logical patch could encode to different byte sequences (e.g., due to non-deterministic
 * object key ordering), then:
 *
 * 1. **Duplicate patches** could exist with different SHAs
 * 2. **Deduplication** would fail - the same operation stored multiple times
 * 3. **Causality tracking** would break - version vectors rely on exact SHA matching
 * 4. **Sync protocols** would transfer redundant data
 *
 * ## The cbor-x Limitation
 *
 * Unlike some CBOR libraries, `cbor-x` does not provide built-in canonical/deterministic
 * encoding. JavaScript object key enumeration order is insertion-order (per ES2015+),
 * which means `{ b: 1, a: 2 }` and `{ a: 2, b: 1 }` would encode differently despite
 * being logically equivalent.
 *
 * ## Our Solution: Pre-encoding Key Sorting
 *
 * Before encoding, we recursively sort all object keys using JavaScript's default
 * lexicographic sort (via {@link sortKeys}). This produces deterministic,
 * lexicographically-sorted CBOR for WARP patches.
 *
 * **Important**: This is NOT RFC 7049 Section 3.9 canonical CBOR, which requires
 * byte-length-first ordering (shorter keys before longer keys, then lexicographic
 * within same length). Our approach uses simple lexicographic ordering, which is
 * sufficient for WARP's content-addressing needs but not interoperable with systems
 * expecting strict RFC 7049 canonical form.
 *
 * This ensures:
 *
 * - **Determinism**: Same input always produces identical bytes
 * - **Verifiability**: Patches can be re-encoded and compared byte-for-byte
 *
 * @module infrastructure/codecs/CborCodec
 * @see {@link https://cbor.io/} for CBOR specification
 * @see {@link https://tools.ietf.org/html/rfc7049#section-3.9} for Canonical CBOR
 * @see {@link https://github.com/kriszyp/cbor-x} for cbor-x library
 */

import { Encoder, decode as cborDecode } from 'cbor-x';
import CodecPort, { type CodecDecodeBound } from '../../ports/CodecPort.ts';
import MessageCodecError from '../../domain/errors/MessageCodecError.ts';
import { DEFAULT_DECODE_MAX_DEPTH } from '../../domain/types/codec/CodecDecodeDepth.ts';
import {
  validateGenericBoundedCbor,
  type CborStructureLimits,
  type CborValidationErrorFactory,
} from '../adapters/BoundedCborValidation.ts';
import CborBoundExceeded from '../adapters/CborBoundExceeded.ts';
import type CborRefusal from '../adapters/CborRefusal.ts';

/**
 * Pre-configured cbor-x encoder instance.
 *
 * Configuration options:
 * - `useRecords: false` - Disables cbor-x's record extension (which uses a custom
 *   CBOR tag for repeated object structures). We use standard CBOR maps for maximum
 *   interoperability with other CBOR implementations.
 * - `mapsAsObjects: true` - Decodes CBOR maps as JavaScript plain objects rather than
 *   Map instances. This matches the expected input format for WARP patches.
 */
const encoder = new Encoder({
  useRecords: false,
  mapsAsObjects: true,
});

/** The default decode bound in bytes, which the write journal also uses as its per-record limit (#1074). */
export const MAX_CBOR_DECODE_BYTES = 5 * 1024 * 1024;
const CBOR_DECODE_STRUCTURE_LIMITS: CborStructureLimits = Object.freeze({
  maxContainerEntries: 1_000_000,
  maxDepth: DEFAULT_DECODE_MAX_DEPTH,
  maxItems: 1_000_000,
});
/** The default decode bound of every repository blob that has no bound of its own, cone records included (#1292). */
export const DEFAULT_DECODE_BOUND: CodecDecodeBound = Object.freeze({
  maxBytes: MAX_CBOR_DECODE_BYTES,
  structureLimits: CBOR_DECODE_STRUCTURE_LIMITS,
});

const CBOR_NATIVE_TYPES: ReadonlyArray<Function> = [Uint8Array, Date, RegExp, Set, Map];

/**
 * Returns true if the value is a built-in type with its own CBOR encoding.
 */
function isCborNative(value: object): boolean {
  return CBOR_NATIVE_TYPES.some((T) => value instanceof (T as new (...args: unknown[]) => unknown));
}

/**
 * Checks if a value should have its keys sorted for canonical CBOR.
 * Returns true for plain objects AND domain class instances.
 * Returns false for built-in types with their own CBOR representation.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !isCborNative(value);
}

/**
 * Sorts the keys of a plain object and recursively processes values.
 */
function sortPlainObject(obj: Record<string, unknown>): Record<string, unknown> {
  const sorted: Record<string, unknown> = {};
  // Key sort ensures deterministic CBOR encoding regardless of insertion order.
  // Required for content-addressed storage where byte-identical encoding is critical.
  const keys = Object.keys(obj).sort();
  for (const key of keys) {
    sorted[key] = sortKeys(obj[key]);
  }
  return sorted;
}

/**
 * Converts a Map to a sorted plain object with recursive value processing.
 * Validates that all Map keys are strings (required for CBOR encoding).
 */
function sortMapToObject(map: Map<unknown, unknown>): Record<string, unknown> {
  const keys = Array.from(map.keys());
  for (const key of keys) {
    if (typeof key !== 'string') {
      throw new MessageCodecError(
        `Map keys must be strings for CBOR encoding, got ${typeof key}`,
        { code: 'E_CBOR_MAP_KEY_TYPE', context: { actual: typeof key } },
      );
    }
  }
  const sorted: Record<string, unknown> = {};
  (keys as string[]).sort();
  for (const key of (keys as string[])) {
    sorted[key] = sortKeys(map.get(key));
  }
  return sorted;
}

/**
 * Recursively sorts object keys to ensure deterministic/canonical encoding.
 *
 * This function transforms any JavaScript value into an equivalent structure
 * where all object keys are sorted lexicographically. This is necessary because
 * cbor-x encodes object keys in enumeration order, and JavaScript object key
 * enumeration follows insertion order.
 */
function sortKeys(value: unknown): unknown {
  // Nullish values and primitives pass through
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value !== 'object') {
    return value;
  }

  return _sortComposite(value);
}

/**
 * Sorts keys for composite values (arrays, plain objects, Maps).
 */
function _sortComposite(value: object): unknown {
  if (Array.isArray(value)) {
    return (value as unknown[]).map(sortKeys);
  }
  if (isPlainObject(value)) {
    return sortPlainObject(value);
  }
  if (value instanceof Map) {
    return sortMapToObject(value as Map<unknown, unknown>);
  }
  return value;
}

/**
 * Encodes data to canonical CBOR bytes with deterministic output.
 *
 * This function guarantees that logically equivalent inputs always produce
 * byte-identical outputs. It achieves this by recursively sorting all object
 * keys before encoding, ensuring consistent key ordering regardless of how
 * the input object was constructed.
 */
export function encode(data: unknown): Uint8Array {
  const sorted = sortKeys(data);
  return encoder.encode(sorted);
}

/**
 * Decodes CBOR bytes to a JavaScript value.
 *
 * Every repository blob is untrusted input, because peers replicate it
 * through Git. This function rejects payloads over five MiB and structurally
 * validates depth, cardinality and tags before the optimized cbor-x decoder
 * can allocate containers from untrusted length declarations or interpret a
 * tag. Only tags 0, 1, 2, 3 and 64 are admitted over supported content
 * encodings. Tag 1 accepts smaller integer and floating epoch encodings;
 * eight-byte integer representations are refused before the full decoder.
 * Supported `Date`, `bigint` and `Uint8Array` forms round-trip. Tags for
 * `RegExp`, `Set`, `Map` or shared references are refused.
 */
export function decode(buffer: Uint8Array): unknown {
  return decodeWithin(buffer, DEFAULT_DECODE_BOUND);
}

/**
 * Decodes CBOR bytes under `bound` in place of the default five MiB bound,
 * with the same structural and tag checks. An artifact family whose writers
 * refuse anything above its own bound (index shards, #1159) is read with it.
 */
export function decodeWithin(buffer: Uint8Array, bound: CodecDecodeBound): unknown {
  requireBoundedCbor(buffer, boundedDecodeError, bound);
  return cborDecode(buffer);
}

/**
 * Refuses a CBOR blob that breaks `bound` (the default decode bound unless
 * given), before any decoder reads it.
 *
 * `refuse` makes the error for a refusal. A reader keeps the default,
 * `E_CBOR_DECODE_BOUNDS`. A writer that must not store bytes that a reader
 * would refuse passes its own error.
 */
export function requireBoundedCbor(
  buffer: Uint8Array,
  refuse: CborValidationErrorFactory = boundedDecodeError,
  bound: CodecDecodeBound = DEFAULT_DECODE_BOUND,
): void {
  if (buffer.byteLength > bound.maxBytes) {
    throw refuse(new CborBoundExceeded(
      `encoded byte length ${String(buffer.byteLength)} exceeds ${String(bound.maxBytes)}`,
    ));
  }
  validateGenericBoundedCbor(buffer, bound.structureLimits, refuse);
}

function boundedDecodeError(refusal: CborRefusal): MessageCodecError {
  const { reason } = refusal;
  return new MessageCodecError(`CBOR decode rejected: ${reason}`, {
    code: 'E_CBOR_DECODE_BOUNDS',
    context: { reason },
  });
}

/**
 * CBOR codec implementing CodecPort with canonical/deterministic encoding.
 */
export class CborCodec extends CodecPort {
  /**
   * Encodes data to canonical CBOR bytes with sorted keys.
   */
  override encode<TEncoded = unknown>(data: TEncoded): Uint8Array {
    return encode(data);
  }

  /**
   * Decodes CBOR bytes to a typed JavaScript value. The caller
   * supplies the expected `TDecoded` at the call site; the
   * adapter's cbor-x round-trip returns whatever shape the bytes
   * encoded to, cast to the caller's declared type.
   */
  override decode<TDecoded = unknown>(buffer: Uint8Array): TDecoded {
    return decode(buffer) as TDecoded;
  }

  /** Decodes CBOR bytes to a typed value under an explicit decode bound. */
  override decodeWithin<TDecoded = unknown>(buffer: Uint8Array, bound: CodecDecodeBound): TDecoded {
    return decodeWithin(buffer, bound) as TDecoded;
  }
}

export default new CborCodec();
