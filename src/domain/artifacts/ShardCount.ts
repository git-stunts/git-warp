import WarpError from '../errors/WarpError.ts';

/** Returns a count or next id of an index shard when it is a non-negative safe integer. */
export default function requireShardCount(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new WarpError(`${field} must be a non-negative integer`, 'E_INVALID_SHARD');
  }
  return value;
}
