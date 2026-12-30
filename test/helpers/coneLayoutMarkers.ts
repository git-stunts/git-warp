/*
 * The layout markers that unreleased builds wrote, as literal text (#1293).
 * They do not derive from the current marker, so a change of the current
 * marker cannot change what a fixture of an old head says.
 */

const ADMISSION = 'admission add-dot-ownership/1\n';

/** Layout 7 (#1292): directories in content-defined leaves. It had no admission line. */
export const LAYOUT_7_MARKER = 'git-warp cone record trie\nlayout 7: 16-way route digits, buckets of 32 records; entity admission index; concurrent siblings; '
  + 'ordinal liveness, adjacency and edge-label selection blocks of 1024 ordinals in chunks of 65536; no adjacency pages; '
  + 'selection directories in content-defined leaves of 16 entries on average under a root\n';

/** Layout 8 (#1347): bounded radix-4 directories, no edge posting lists. */
export const LAYOUT_8_MARKER = 'git-warp cone record trie\nlayout 8: 16-way route digits, buckets of 32 records; entity admission index; concurrent siblings; '
  + 'ordinal liveness, adjacency and edge-label selection blocks of 1024 ordinals in chunks of 65536; no adjacency pages; '
  + `radix-4 selection directories with buckets of at most 32 entries and ordered chunk traversal\n${ADMISSION}`;

/** Layout 9 (#1437) without the admission line: edge posting lists, no presence blocks. */
export const LAYOUT_9_GEOMETRY = 'git-warp cone record trie\nlayout 9: 16-way route digits, buckets of 32 records; entity admission index; concurrent siblings; '
  + 'ordinal liveness, adjacency and edge-label selection blocks of 1024 ordinals in chunks of 65536; no adjacency pages; '
  + 'radix-4 selection directories with buckets of at most 32 entries and ordered chunk traversal; '
  + 'ordered radix-4 edge posting lists by direction and subject, with and without a label, with buckets of at most 32 entries\n';

/** Layout 9 (#1437) with the admission line. */
export const LAYOUT_9_MARKER = `${LAYOUT_9_GEOMETRY}${ADMISSION}`;

/** Layout 10 (#1293) without the admission line: presence blocks, and no word about the overruled clears (#1669). */
export const LAYOUT_10_GEOMETRY = 'git-warp cone record trie\nlayout 10: 16-way route digits, buckets of 32 records; entity admission index; concurrent siblings; '
  + 'ordinal liveness, adjacency and edge-label selection blocks of 1024 ordinals in chunks of 65536; no adjacency pages; '
  + 'radix-4 selection directories with buckets of at most 32 entries and ordered chunk traversal; '
  + 'ordered radix-4 edge posting lists by direction and subject, with and without a label, with buckets of at most 32 entries; '
  + 'property and byte-content presence blocks under one shared directory per OR-Set\n';

/** Layout 10 (#1293) with the admission line. */
export const LAYOUT_10_MARKER = `${LAYOUT_10_GEOMETRY}${ADMISSION}`;
