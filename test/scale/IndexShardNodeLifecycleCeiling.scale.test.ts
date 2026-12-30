/**
 * Scale-verification lane (#1341, `npm run test:scale`): the node lifecycle shard ceiling at
 * the production item limit, where scale is the invariant. The unit suite checks the same edge
 * at an injected limit of one record (IndexShardEncodeTransform.nodeLifecycleSize.test.ts).
 *
 * Oracle: a cleared record is 18 CBOR items and the envelope 5, so
 * floor((2,000,000 - 5) / 18) = 111,110 records fit the 2,000,000-item limit. This
 * fixture crosses the separate 16 MiB byte limit first.
 */
import { describe, expect, it } from 'vitest';
import { INDEX_SHARD_LIMITS } from '../../src/domain/materialization/IndexShardLimits.ts';
import {
  LIFECYCLE_ENVELOPE_ITEMS, REMOVED_RECORD_ITEMS, lifecycleShardSizes, removedNodesInOneShard,
} from '../helpers/RemovedNodeLifecycleShard.ts';

const CASE_TIMEOUT_MS = 120_000;
const FULL_RECORDS = Math.floor((INDEX_SHARD_LIMITS.structureLimits.maxItems - LIFECYCLE_ENVELOPE_ITEMS) / REMOVED_RECORD_ITEMS);

describe('node lifecycle shard ceiling at the production item limit', () => {
  it('admits one shard of 111,110 removed-node records under the item limit', async () => {
    expect(FULL_RECORDS).toBe(111_110);
    const sizes = await lifecycleShardSizes(removedNodesInOneShard(FULL_RECORDS));
    expect([...sizes.keys()]).toEqual(['life_aa.cbor', 'life_receipt.cbor']);
    expect(sizes.get('life_aa.cbor')).toBe(17_489_744);
    expect(sizes.get('life_aa.cbor')).toBeGreaterThan(INDEX_SHARD_LIMITS.maxBytes);
  }, CASE_TIMEOUT_MS);

  it('refuses one shard of 111,111 removed-node records', async () => {
    await expect(lifecycleShardSizes(removedNodesInOneShard(FULL_RECORDS + 1))).rejects.toMatchObject({
      code: 'E_INDEX_SHARD_MALFORMED',
      context: { reason: 'decoded item count exceeds the configured maximum' },
    });
  }, CASE_TIMEOUT_MS);
});
