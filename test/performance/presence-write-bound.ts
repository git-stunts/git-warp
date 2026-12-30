/**
 * Prints the property-key bound of the shared presence directory (#1293) as
 * JSON: what a newcomer's first node with 0, 1, 8 and 64 property keys writes
 * when the listed writers already fill the same keys.
 *
 * Usage: node test/performance/presence-write-bound.ts [listed writers]
 *
 * The default is 4,095 listed writers and one newcomer, the local writer
 * limit. More writers exist only through sync.
 */
import HostClockAdapter from '../../src/infrastructure/adapters/HostClockAdapter.ts';
import { NEWCOMER, ownNode, presenceSeed, presenceWrites } from '../helpers/presenceHub.ts';

const KEYS = [0, 1, 8, 64];
const REPEATS = 20;
const CLOCK = new HostClockAdapter();
const listed = Number.parseInt(process.argv[2] ?? '4095', 10);
const seed = await presenceSeed(listed, Math.max(...KEYS));
const rows: Record<string, number>[] = [];
for (const keys of KEYS) {
  const writes = await presenceWrites({ store: seed.store.fork(), root: seed.root }, ownNode(NEWCOMER, keys));
  const start = CLOCK.nowMs();
  for (let repeat = 0; repeat < REPEATS; repeat += 1) {
    await presenceWrites({ store: seed.store.fork(), root: seed.root }, ownNode(NEWCOMER, keys));
  }
  const meanMs = (CLOCK.nowMs() - start) / REPEATS;
  rows.push({
    listed, keys,
    presenceDirectoryRecords: writes.presenceDirectory.length,
    presenceDirectoryBytes: writes.presenceDirectoryBytes,
    presenceBlocks: writes.presenceBlocks,
    presenceBlockBytes: writes.presenceBlockBytes,
    otherSelectionRecords: writes.otherSelection.length,
    meanMs,
  });
}
console.log(JSON.stringify(rows, null, 2));
