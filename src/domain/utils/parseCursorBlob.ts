/**
 * Utilities for parsing immutable seek-cursor pages retained by git-cas.
 *
 * @module parseCursorBlob
 */

import PersistenceError from '../errors/PersistenceError.ts';

interface CursorBlob {
  readonly tick: number;
  readonly mode?: string;
  readonly [key: string]: unknown; // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
}

/**
 * Parses and validates a cursor blob (Uint8Array) into a cursor object.
 *
 * The blob must contain UTF-8-encoded JSON representing a plain object with at
 * minimum a finite numeric `tick` field.  Any additional fields (e.g. `mode`,
 * `name`) are preserved in the returned object.
 *
 * @throws {Error} If `buf` is not valid JSON
 * @throws {Error} If the parsed value is not a plain JSON object (e.g. array,
 *   null, or primitive)
 * @throws {Error} If the `tick` field is missing, non-numeric, NaN, or
 *   Infinity
 *
 * @example
 * const buf = new TextEncoder().encode('{"tick":5,"mode":"lamport"}');
 * const cursor = parseCursorBlob(buf, 'active cursor');
 * // => { tick: 5, mode: 'lamport' }
 *
 * @example
 * // Throws: "Corrupted active cursor: blob is not valid JSON"
 * parseCursorBlob(new TextEncoder().encode('not json'), 'active cursor');
 */
export function parseCursorBlob(buf: Uint8Array, label: string): CursorBlob {
  let raw: unknown; // nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  try {
    raw = JSON.parse(new TextDecoder().decode(buf)); // nosemgrep: ts-no-json-parse-in-core -- 0025B
  } catch {
    throw new PersistenceError(`Corrupted ${label}: blob is not valid JSON`, PersistenceError.E_MISSING_OBJECT);
  }

  assertPlainObject(raw, label);
  assertFiniteTick(raw, label);

  return raw;
}

/**
 * Asserts that the parsed value is a non-null, non-array object.
 */
function assertPlainObject(val: unknown, label: string): asserts val is Record<string, unknown> { // nosemgrep: ts-no-record-string-unknown-outside-adapters -- 0025B; nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  if (val === null || typeof val !== 'object' || Array.isArray(val)) {
    throw new PersistenceError(`Corrupted ${label}: expected a JSON object`, PersistenceError.E_MISSING_OBJECT);
  }
}

/**
 * Asserts that the object has a finite numeric `tick` field.
 */
function assertFiniteTick(obj: Record<string, unknown>, label: string): asserts obj is { tick: number; [key: string]: unknown } { // nosemgrep: ts-no-record-string-unknown-outside-adapters -- 0025B; nosemgrep: ts-no-unknown-outside-adapters -- 0025B
  const { tick } = obj;
  if (typeof tick !== 'number' || !Number.isFinite(tick)) {
    throw new PersistenceError(`Corrupted ${label}: missing or invalid numeric tick`, PersistenceError.E_MISSING_OBJECT);
  }
}
