/**
 * The largest `maxEntries` a ref-target listing accepts (#1500). It is Git's
 * `for-each-ref --count` limit, the largest signed 32-bit integer.
 */
export const MAX_REF_LISTING_ENTRIES = 2_147_483_647;
