/**
 * Reads the fields of a decoded node lifecycle family member, and reports
 * each value that is not of the expected form as a malformed shard.
 *
 * @module domain/services/index/LifecycleShardFields
 */

import IndexError from '../../errors/IndexError.ts';
import WarpError from '../../errors/WarpError.ts';
import type CodecValue from '../../types/codec/CodecValue.ts';

export type CodecRecord = { readonly [key: string]: CodecValue };

export function requireTuple(value: CodecValue | undefined, length: number, path: string): readonly CodecValue[] {
  const tuple = requireArray(value, path);
  if (tuple.length !== length) {
    throw malformed(path, `expected ${String(length)} fields`);
  }
  return tuple;
}

export function requireArray(value: CodecValue | undefined, path: string): readonly CodecValue[] {
  if (!isCodecArray(value)) {
    throw malformed(path, 'expected an array');
  }
  return value;
}

export function requireString(value: CodecValue | undefined, path: string): string {
  if (typeof value !== 'string') {
    throw malformed(path, 'expected a string');
  }
  return value;
}

export function requireNumber(value: CodecValue | undefined, path: string): number {
  if (typeof value !== 'number') {
    throw malformed(path, 'expected a number');
  }
  return value;
}

/** Runs a validating constructor and reports its refusal as a malformed shard. */
export function validated<T>(path: string, construct: () => T): T {
  try {
    return construct();
  } catch (error) {
    if (error instanceof WarpError && !(error instanceof IndexError)) {
      throw malformed(path, error.message);
    }
    throw error;
  }
}

function isCodecArray(value: CodecValue | undefined): value is readonly CodecValue[] {
  return Array.isArray(value);
}

export function isCodecRecord(value: CodecValue): value is CodecRecord {
  if (value === null || typeof value !== 'object' || isCodecArray(value)) {
    return false;
  }
  const prototype = Reflect.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function malformed(path: string, reason: string): IndexError {
  return new IndexError(`NodeLifecycleShardReader: invalid shard '${path}' (${reason})`, {
    code: 'E_INDEX_SHARD_MALFORMED',
    context: { path, reason },
  });
}
